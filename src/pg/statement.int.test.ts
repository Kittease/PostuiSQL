// Statements with parameters, on the development server. `test/connection-native.int.test.ts`
// compiles this file and runs it again as a native executable.
import assert from "node:assert/strict"
import { test } from "node:test"
import {
  connectionsTo,
  errorOf,
  pgErrorOf,
  readValue,
  same,
} from "../../test/helpers/connection.ts"
import { createTestDatabase } from "../../test/helpers/db.ts"
import type { Connection } from "../core/connection.ts"
import { RefusedError } from "../core/errors.ts"
import { quoteIdentifier } from "../core/quote.ts"
import type { ResultSet, Value } from "../core/result.ts"
import { createTypeRegistry } from "./types/index.ts"

const db = createTestDatabase()
const { targetWith, withConnection } = connectionsTo(db)

/** Runs something on a connection of its own to the test database. */
function connected(use: (connection: Connection) => Promise<void>): Promise<void> {
  return withConnection(targetWith(), use)
}

/** Waits for us to refuse, checks that the connection still works, and returns the message. */
async function refusalOf(connection: Connection, sql: string, params: Value[]): Promise<string> {
  const error = await errorOf(connection.execute(sql, params))
  assert.ok(error instanceof RefusedError, `${sql}: ${error}`)
  assert.equal(await readValue(connection, "SELECT 'usable'"), "usable")
  return error.message
}

test("binds the parameters of a statement", async () => {
  await connected(async (connection) => {
    same(await connection.execute("select $1::int + $2::int", ["40", "2"]), {
      fields: [{ name: "?column?", typeOid: 23, typeModifier: -1, tableOid: 0, columnNumber: 0 }],
      rows: [["42"]],
      command: "SELECT 1",
      rowCount: 1,
      notices: [],
    })
    const quoted = "'; DROP TABLE orders; -- \\ é😀 $1"
    same((await connection.execute("select $1::text, $1 || ''", [quoted])).rows, [[quoted, quoted]])
  })
})

test("runs a statement without parameters", async () => {
  await connected(async (connection) => {
    const { rows } = await connection.execute("select '$1', id from orders order by id limit 2", [])
    same(rows, [
      ["$1", "1"],
      ["$1", "2"],
    ])
    const empty: ResultSet = { fields: [], rows: [], command: "", rowCount: null, notices: [] }
    same(await connection.execute("", []), empty)
    same(await connection.execute(" -- nothing", []), empty)
  })
})

test("each field tells the table and the column it comes from", async () => {
  await connected(async (connection) => {
    const orders = Number(await readValue(connection, "SELECT 'orders'::regclass::oid"))
    const customers = Number(await readValue(connection, "SELECT 'customers'::regclass::oid"))
    const sql = `select o.id, c.name, 1 as one, o.total, c.country as "from"
      from orders o join customers c on c.id = o.customer_id`
    const expected = [
      { name: "id", typeOid: 20, typeModifier: -1, tableOid: orders, columnNumber: 1 },
      { name: "name", typeOid: 25, typeModifier: -1, tableOid: customers, columnNumber: 4 },
      { name: "one", typeOid: 23, typeModifier: -1, tableOid: 0, columnNumber: 0 },
      // The precision, the scale and 4: numeric(10,2).
      {
        name: "total",
        typeOid: 1700,
        typeModifier: 10 * 65536 + 2 + 4,
        tableOid: orders,
        columnNumber: 4,
      },
      { name: "from", typeOid: 1042, typeModifier: 2 + 4, tableOid: customers, columnNumber: 5 },
    ]
    same((await connection.execute(`${sql} limit 3`, [])).fields, expected)
    const filtered = await connection.execute(`${sql} where o.id = $1`, ["1"])
    same(filtered.fields, expected)
    assert.equal(filtered.rows.length, 1)
    const none = await connection.execute(`${sql} where o.id = $1`, ["-1"])
    same(none.fields, expected)
    same(none.rows, [])
  })
})

test("NULL goes both ways and is not empty text", async () => {
  await connected(async (connection) => {
    const sql = "select $1::text, $1::text is null, $2::text, $2::text is null, $3::int"
    same((await connection.execute(sql, [null, "", null])).rows, [[null, "t", "", "f", null]])
  })
})

test("writes rows, and returns the count, the rows and the notices", async () => {
  await connected(async (connection) => {
    await connection.query("CREATE TABLE notes (id int PRIMARY KEY, body text)")
    const insert = "INSERT INTO notes VALUES ($1, $2), ($3, $4)"
    const inserted = await connection.execute(insert, ["1", "one", "2", null])
    same([inserted.command, inserted.rowCount], ["INSERT 0 2", 2])
    same(inserted.fields, [])
    const updated = await connection.execute(
      "UPDATE notes SET body = $1 WHERE id = $2 RETURNING *",
      ["two", "2"],
    )
    same([updated.command, updated.rowCount], ["UPDATE 1", 1])
    same(updated.rows, [["2", "two"]])
    const created = await connection.execute("CREATE TABLE IF NOT EXISTS notes ()", [])
    same(
      created.notices.map(({ code }) => code),
      ["42P07"],
    )
  })
})

test("an error at any step leaves the connection ready for the next statement", async () => {
  await connected(async (connection) => {
    await connection.query("CREATE TABLE late (id int UNIQUE DEFERRABLE INITIALLY DEFERRED)")
    const failures: [sql: string, params: Value[], code: string][] = [
      // Parse
      ["selec 1", [], "42601"],
      ["selec $1", ["1"], "42601"],
      ["select nope from orders where id = $1", ["1"], "42703"],
      ["select 1; select 2", [], "42601"],
      ["select $1::int; select 2", ["1"], "42601"],
      // Bind
      ["select $1::order_status", ["nope"], "22P02"],
      // Execute
      ["select 1 / $1::int", ["0"], "22012"],
      ["select 1 / 0", [], "22012"],
      // The end of the transaction
      ["insert into late values ($1), ($1)", ["1"], "23505"],
    ]
    for (const [sql, params, code] of failures) {
      assert.equal((await pgErrorOf(connection.execute(sql, params))).code, code, sql)
      assert.equal(connection.transactionState, "idle")
      same((await connection.execute("select $1::int", ["7"])).rows, [["7"]])
    }
    assert.equal((await pgErrorOf(connection.execute("select 1 +", []))).position, 11)
  })
})

test("works inside a transaction, which an error breaks and a refusal does not", async () => {
  await connected(async (connection) => {
    await connection.query("BEGIN")
    await connection.execute("CREATE TABLE inside (id int)", [])
    await connection.execute("INSERT INTO inside VALUES ($1)", ["1"])
    const states = [connection.transactionState]
    await refusalOf(connection, "INSERT INTO inside VALUES ($1)", ["x"])
    states.push(connection.transactionState)
    await pgErrorOf(connection.execute("select nope", []))
    states.push(connection.transactionState)
    await connection.execute("ROLLBACK", [])
    states.push(connection.transactionState)
    same(states, ["in-transaction", "in-transaction", "failed", "idle"])
    assert.equal(await readValue(connection, "SELECT to_regclass('inside')"), null)
  })
})

test("refuses a value that is not of the type of its parameter, before the statement runs", async () => {
  await connected(async (connection) => {
    await connection.query("CREATE DOMAIN birthday AS date")
  })
  await connected(async (connection) => {
    const refusals: [sql: string, params: Value[], message: RegExp][] = [
      ["select $1::text, $2::int", ["a", "abc"], /^\$2: "abc" is not a valid integer\./],
      // The server would read it as January or as February.
      ["select $1::date", ["01/02/2026"], /^\$1: "01\/02\/2026" is not a valid date\./],
      ["select $1::birthday", ["01/02/2026"], /^\$1: birthday: /],
      ["select $1::int[]", ["{1,x}"], /^\$1: Element 2: /],
      ["delete from orders where id > $1", ["x"], /^\$1: "x" is not a valid bigint\./],
      ["select $1::int + $2::int", ["1"], /needs 2 values, not 1\./],
      ["select $1::int", [], /needs 1 value, not 0\./],
      ["select 1", ["1"], /needs 0 values, not 1\./],
      ["select 'a\0b'", [], /null character/],
    ]
    for (const [sql, params, message] of refusals) {
      assert.match(await refusalOf(connection, sql, params), message)
    }
  })
})

test("refuses COPY with the client and stays usable", async () => {
  await connected(async (connection) => {
    for (const sql of ["COPY orders TO STDOUT", "COPY newsletter_signups FROM STDIN"]) {
      assert.equal(
        await refusalOf(connection, sql, []),
        "COPY to or from the client is not supported yet.",
      )
      same((await connection.execute("select $1::int", ["7"])).rows, [["7"]])
    }
  })
})

test("takes its turn among other calls", async () => {
  await connected(async (connection) => {
    const abort = new AbortController()
    const first = connection.query("CREATE TEMP TABLE line (n int); SELECT pg_sleep(0.1)")
    const second = pgErrorOf(
      connection.execute("INSERT INTO line VALUES ($1)", ["2"], { signal: abort.signal }),
    )
    const third = connection.execute("INSERT INTO line VALUES ($1)", ["3"])
    const fourth = connection.execute("SELECT n FROM line WHERE n > $1", ["0"])
    abort.abort()
    assert.equal((await second).code, "57014")
    await first
    await third
    same((await fourth).rows, [["3"]])
  })
})

test("knows the types of the database", async () => {
  db.psql(`
    CREATE TYPE audit.mood AS ENUM ('so "so"', 'a,b', 'NULL');
    CREATE TYPE audit.nothing AS ENUM ();
    CREATE TYPE audit.address AS (street text, city text)`)
  await connected(async (connection) => {
    const named = connection.types.map((type) => {
      const detail = type.kind === "enum" ? type.labels.join("|") : ""
      return `${type.kind} ${type.name} ${detail}`.trim()
    })
    for (const expected of [
      "enum order_status pending|paid|shipped|refunded|cancelled",
      "domain email_address",
      'enum audit.mood so "so"|a,b|NULL',
      "enum audit.nothing",
      "other audit.address",
      "other pg_lsn",
    ]) {
      assert.ok(named.includes(expected), expected)
    }
    // Neither the built-in types that have a codec, nor the row types of tables.
    assert.equal(named.filter((name) => / (integer|orders|jsonb)$/.test(name)).length, 0)
  })
})

test("every sample of the seed is decoded by its codec and found again as a parameter", async () => {
  await connected(async (connection) => {
    const types = createTypeRegistry(connection.types)
    const { fields, rows } = await connection.execute("select * from type_samples", [])
    assert.equal(fields.length, 26)
    assert.ok(rows.length > 1)
    for (const row of rows) {
      for (const [index, { name, typeOid }] of fields.entries()) {
        const value = row[index] ?? null
        if (value === null) {
          continue
        }
        const codec = types.codec(typeOid)
        assert.notEqual(codec.kind, "unknown", name)
        assert.equal(codec.decode(value).kind, codec.kind, `${name}: ${value}`)
        // json has no equality, so the texts are compared.
        const column = quoteIdentifier(name)
        const type = await readValue(
          connection,
          `SELECT format_type(atttypid, atttypmod) FROM pg_attribute
           WHERE attrelid = 'type_samples'::regclass AND attname = '${name}'`,
        )
        const found = await connection.execute(
          `select ${column} from type_samples where id = $1 and ${column}::text = $2::${type}::text`,
          [row[0] ?? null, value],
        )
        same(found.rows, [[value]])
      }
    }
  })
})

test("a label added to an enum after connecting is accepted", async () => {
  await connected(async (connection) => {
    db.psql("ALTER TYPE product_category ADD VALUE 'chairs'")
    const sql = "select $1::product_category, $2::product_category[]"
    same((await connection.execute(sql, ["chairs", "{chairs}"])).rows, [["chairs", "{chairs}"]])
  })
})

test("values keep one format whatever the settings of the database", async () => {
  // Not in order, so that a mistake about one of them shows.
  db.psql(`
    ALTER DATABASE ${db.name} SET DateStyle = 'SQL, DMY';
    ALTER DATABASE ${db.name} SET IntervalStyle = 'iso_8601';
    ALTER DATABASE ${db.name} SET bytea_output = 'escape'`)
  try {
    await connected(async (connection) => {
      const sql = "select $1::date, $2::interval, $3::bytea"
      const values: Value[] = ["2026-02-01", "1 day 02:00:00", "\\x00ff"]
      same((await connection.execute(sql, values)).rows, [values])
      // The order of day and month in SQL written by hand is still the one of the database.
      assert.equal(await readValue(connection, "SELECT '01/02/2026'::date"), "2026-02-01")
    })
  } finally {
    db.psql(`ALTER DATABASE ${db.name} RESET ALL`)
  }
})
