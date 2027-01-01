// Imports rows into copies of the seed. `test/connection-native.int.test.ts` compiles this file and
// runs it again as a native executable.

import assert from "node:assert/strict"
import { test } from "node:test"
import {
  connectionErrorOf,
  connectionsTo,
  errorOf,
  pgErrorOf,
  same,
} from "../../test/helpers/connection.ts"
import { createTestDatabase } from "../../test/helpers/db.ts"
import { timeLimit } from "../../test/helpers/speed.ts"
import type { Relation } from "../core/catalog.ts"
import type { Connection } from "../core/connection.ts"
import { isCancelled, RefusedError } from "../core/errors.ts"
import type { ImportOptions, ImportProgress, ImportResult } from "../core/import.ts"
import type { Row } from "../core/result.ts"
import { createCatalogService } from "../engines/postgresql/catalog.ts"
import { createDataService } from "../engines/postgresql/data.ts"
import { csvWriter } from "../engines/postgresql/exports.ts"
import { CsvParser } from "../io/csv.ts"
import { writeAll } from "../io/rows.ts"
import { matchHeader } from "./import-check.ts"

const db = createTestDatabase()
const { targetWith, withConnection } = connectionsTo(db)
const catalog = createCatalogService()
const data = createDataService(catalog)

async function relationOf(connection: Connection, name: string): Promise<Relation> {
  const { relations } = await catalog.refresh(connection)
  const found = relations.find((one) => one.name === name && one.schema === "public")
  assert.ok(found !== undefined, name)
  return found
}

/** Imports the text of a CSV file into a table of `public`. */
async function importText(
  connection: Connection,
  table: string,
  text: string,
  options: ImportOptions = {},
): Promise<ImportResult> {
  const parser = new CsvParser()
  const [header = [], ...rows] = [...parser.push(text), ...parser.end()]
  const relation = await relationOf(connection, table)
  const { matched } = matchHeader(header, relation)
  const columns = matched.map(({ column }) => column)
  const values = rows.map((row): Row => matched.map(({ position }) => row[position] ?? null))
  return data.importRows(connection, { relation, columns, rows: values }, options)
}

/** An `orders` file with that many rows, of which one can be replaced. */
function ordersFile(count: number, replaced = 0, line = ""): string {
  const lines = ["customer_id,status,total,currency,shipped_at"]
  for (let row = 1; row <= count; row++) {
    lines.push(row === replaced ? line : `${(row % 50) + 1},paid,${row}.50,EUR,`)
  }
  return lines.join("\n")
}

const countOrders = () => db.psql("SELECT count(*) FROM public.orders")

async function failureOf(result: Promise<ImportResult>) {
  const outcome = await result
  assert.ok(!outcome.ok, "It was accepted.")
  return outcome
}

test("a file of 10,000 rows is imported", async () => {
  await withConnection(targetWith(), async (connection) => {
    const before = Number(countOrders())
    const progress: ImportProgress[] = []
    const result = await importText(connection, "orders", ordersFile(10_000), {
      onProgress: (one) => {
        progress.push(one)
      },
    })
    same(result, { ok: true, count: 10_000 })
    assert.equal(Number(countOrders()), before + 10_000)
    same(
      progress.map(({ rows }) => rows),
      Array.from({ length: 20 }, (_, index) => (index + 1) * 500),
    )
    assert.ok(progress.every(({ phase }) => phase === "writing"))
    assert.equal(
      db.psql("SELECT sum(total) FROM (SELECT total FROM orders ORDER BY id DESC LIMIT 10000) q"),
      "50010000.00",
    )
  })
})

test("a bad value at row 7,000 undoes everything, and its row and column are reported", async () => {
  await withConnection(targetWith(), async (connection) => {
    const before = countOrders()
    const cases = [
      // Noticed before it is sent.
      ["1,paid,abc,EUR,", "total", /^"abc" is not a valid numeric\./],
      ["1,paid,1.5,EUROS,", "currency", /^It has 5 characters, and character\(3\)/],
      [",paid,1.5,EUR,", "customer_id", /^It is empty/],
      // Refused by the server.
      ["1,lost,1.5,EUR,", "status", /^invalid input value for enum order_status: "lost"\.$/],
      ["999999999,paid,1.5,EUR,", "customer_id", /\. Key \(customer_id\)=\(999999999\) is not/],
    ] as const
    for (const [line, column, message] of cases) {
      const failure = await failureOf(
        importText(connection, "orders", ordersFile(10_000, 7000, line)),
      )
      same([failure.firstRow, failure.lastRow, failure.column], [7000, 7000, column])
      assert.match(failure.message, message)
      assert.equal(countOrders(), before)
      assert.equal(connection.transactionState, "idle")
    }
  })
})

test("a row that repeats a key is found, whether the other is in the table or the file", async () => {
  await withConnection(targetWith(), async (connection) => {
    db.psql("CREATE TABLE codes (code text PRIMARY KEY, a int, b int, UNIQUE (a, b))")
    db.psql("INSERT INTO codes VALUES ('taken', 0, 0)")
    const lines = Array.from({ length: 1200 }, (_, row) => `c${row + 1},1,${row + 1}`)
    const file = (row: number, line: string) =>
      ["code,a,b", ...lines.map((one, index) => (index === row - 1 ? line : one))].join("\n")
    const progress: ImportProgress[] = []
    const taken = await failureOf(
      importText(connection, "codes", file(1111, "taken,1,1111"), {
        onProgress: (one) => {
          progress.push(one)
        },
      }),
    )
    same([taken.firstRow, taken.lastRow, taken.column], [1111, 1111, "code"])
    assert.match(taken.message, /"codes_pkey"\. Key \(code\)=\(taken\) already exists\.$/)
    assert.ok(progress.some(({ phase }) => phase === "locating"))
    const repeated = await failureOf(importText(connection, "codes", file(700, "x,1,2")))
    same([repeated.firstRow, repeated.lastRow, repeated.column], [700, 700, "a, b"])
    assert.equal(db.psql("SELECT count(*) FROM codes"), "1")
  })
})

test("check constraints, domains and triggers name the row", async () => {
  await withConnection(targetWith(), async (connection) => {
    const products = "sku,name,category,price\nn1,A,desk,1\nn2,B,desk,-1\nn3,C,desk,1"
    const price = await failureOf(importText(connection, "products", products))
    same([price.firstRow, price.lastRow, price.column], [2, 2, null])
    assert.match(price.message, /violates check constraint "products_price_check"\.$/)

    const signups = "email,source\na@b.c,web\nd@e.f,web\nnobody,web"
    const email = await failureOf(importText(connection, "newsletter_signups", signups))
    same([email.firstRow, email.lastRow, email.column], [3, 3, "email"])

    db.psql(`
      CREATE TABLE guarded (a int);
      CREATE FUNCTION guard() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.a = 3 THEN RAISE 'no 3 here' USING HINT = 'Use 4'; END IF;
        IF NEW.a = 5 THEN RETURN NULL; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER guard BEFORE INSERT ON guarded FOR EACH ROW EXECUTE FUNCTION guard()`)
    const guarded = await failureOf(importText(connection, "guarded", "a\n1\n2\n3\n4"))
    same([guarded.firstRow, guarded.lastRow, guarded.column], [3, 3, null])
    assert.equal(guarded.message, "no 3 here. Use 4.")
    // The trigger leaves one row out, which the count tells.
    same(await importText(connection, "guarded", "a\n1\n5\n6"), { ok: true, count: 2 })
  })
})

test("what is not about the rows is an error", async () => {
  await withConnection(targetWith(), async (connection) => {
    const nobody = db.createRole()
    db.psql(`
      CREATE TABLE late (a int UNIQUE DEFERRABLE INITIALLY DEFERRED);
      CREATE TABLE forbidden (a int)`)
    const late = await pgErrorOf(importText(connection, "late", "a\n1\n1"))
    assert.equal(late.code, "23505")
    assert.equal(db.psql("SELECT count(*) FROM late"), "0")
    try {
      await connection.query(`SET ROLE ${nobody}`)
      const denied = await pgErrorOf(importText(connection, "forbidden", "a\n1\n1"))
      assert.equal(denied.code, "42501")
    } finally {
      await connection.query("RESET ROLE")
    }
  })
})

test("a read-only connection refuses before anything is sent", async () => {
  await withConnection(targetWith({ readOnly: true }), async (connection) => {
    const before = countOrders()
    const error = await errorOf(importText(connection, "orders", ordersFile(1)))
    assert.ok(error instanceof RefusedError, String(error))
    assert.match(error.message, /read-only/)
    assert.equal(countOrders(), before)
  })
})

test("an import can be cancelled between two statements and during one", async () => {
  await withConnection(targetWith(), async (connection) => {
    const before = countOrders()
    const controller = new AbortController()
    const between = importText(connection, "orders", ordersFile(5000), {
      signal: controller.signal,
      onProgress: ({ rows }) => {
        if (rows === 2000) {
          controller.abort()
        }
      },
    })
    assert.ok(isCancelled(await errorOf(between)))
    assert.equal(countOrders(), before)

    db.psql(`
      CREATE TABLE slow (a int);
      CREATE FUNCTION slowly() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_sleep(60); RETURN NEW; END $$;
      CREATE TRIGGER slowly BEFORE INSERT ON slow FOR EACH ROW EXECUTE FUNCTION slowly()`)
    const during = new AbortController()
    const started = Date.now()
    setTimeout(() => during.abort(), 200)
    const slow = importText(connection, "slow", "a\n1", { signal: during.signal })
    assert.ok(isCancelled(await errorOf(slow)))
    assert.ok(Date.now() - started < timeLimit(2000))
    assert.equal(db.psql("SELECT count(*) FROM slow"), "0")
    assert.equal(connection.transactionState, "idle")
  })
})

test("a connection lost in the middle writes nothing", async () => {
  await withConnection(targetWith(), async (connection) => {
    const before = countOrders()
    const [session] = await connection.query("SELECT pg_backend_pid()")
    const pid = session?.rows[0]?.[0] ?? ""
    const lost = importText(connection, "orders", ordersFile(5000), {
      onProgress: ({ rows }) => {
        if (rows === 1000) {
          db.psql(`SELECT pg_terminate_backend(${pid})`)
        }
      },
    })
    assert.equal((await connectionErrorOf(lost)).problem, "lost")
    assert.equal(countOrders(), before)
  })
})

test("every type of the seed comes back the same from a CSV file", async () => {
  await withConnection(targetWith(), async (connection) => {
    const relation = await relationOf(connection, "type_samples")
    const read = async () => {
      const [result] = await connection.query("SELECT * FROM type_samples ORDER BY id")
      return result?.rows ?? []
    }
    const rows = await read()
    assert.ok(rows.length > 0)
    const columns = relation.columns.map(({ name, typeOid }) => ({ name, typeOid }))
    db.psql("TRUNCATE type_samples")
    const result = await importText(connection, "type_samples", writeAll(csvWriter(columns), rows))
    same(result, { ok: true, count: rows.length })
    same(await read(), rows)
  })
})

test("names that need quotes and numbers of an identity column are written", async () => {
  await withConnection(targetWith(), async (connection) => {
    const odd = 'Id,order,with space,"with ""quotes""",été\n901,a,b,c,d'
    same(await importText(connection, "Odd Names", odd), { ok: true, count: 1 })
    assert.equal(db.psql(`SELECT * FROM "Odd Names" WHERE "Id" = 901`), "901|a|b|c|d")
    db.psql("CREATE TABLE numbered (id int GENERATED ALWAYS AS IDENTITY, a text)")
    same(await importText(connection, "numbered", 'id,a\n7,""'), { ok: true, count: 1 })
    assert.equal(db.psql("SELECT id, a = '' FROM numbered"), "7|t")
  })
})

test("a table with many columns fits in the parameters of a statement", async () => {
  await withConnection(targetWith(), async (connection) => {
    const names = Array.from({ length: 300 }, (_, index) => `c${index}`)
    db.psql(`CREATE TABLE wide (${names.map((name) => `${name} int`).join(", ")})`)
    const line = names.map((_, index) => index).join(",")
    const file = [names.join(","), ...Array.from({ length: 500 }, () => line)].join("\n")
    same(await importText(connection, "wide", file), { ok: true, count: 500 })
    assert.equal(db.psql("SELECT count(*), sum(c299) FROM wide"), "500|149500")
  })
})
