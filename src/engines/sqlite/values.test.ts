// What happens to the values of a file when they are read, edited and written back. It also runs as a
// native executable: see test/engines/sqlite/native.test.ts.
import assert from "node:assert/strict"
import { test } from "node:test"
import { same, withFile } from "../../../test/helpers/sqlite.ts"
import type { Field, Value } from "../../core/result.ts"
import type { SqliteConnection } from "./connection.ts"
import { literal } from "./literal.ts"
import { createTypeRegistry } from "./types.ts"
import {
  affinityOfName,
  classOf,
  declaredOf,
  heldOtherwise,
  realText,
  textOf,
  typeNumbers,
} from "./values.ts"

test("a real number keeps its decimals, so that it is not read as an integer", () => {
  const values: readonly unknown[] = [3, -0.5, 1e21, -0, 1e-7, Number.NEGATIVE_INFINITY, 3n]
  same(
    values.map((value) => textOf(value)),
    ["3.0", "-0.5", "1e+21", "-0.0", "1e-7", "-Infinity", "3"],
  )
  same(
    [textOf(new Uint8Array([0, 255])), textOf(new Uint8Array()), textOf(null)],
    ["\\x00ff", "\\x", null],
  )
})

test("the affinity of a declared type is the one that SQLite finds", async () => {
  const names = [
    ...["INTEGER", "bigint", "TINYINT(1)", "FLOATING POINT", "CHARINT"],
    ...["VARCHAR(20)", "nchar(5)", "CLOB", "TEXT", "TEXT BLOB"],
    ...["BLOB", "REAL BLOB", "DOUBLE PRECISION", "float", "REAL"],
    ...["NUMERIC", "DECIMAL(10,2)", "BOOLEAN", "DATE", "DATETIME", "JSON", "UUID", "STRING"],
  ]
  const columns = names.map((name, index) => `c${index} ${name}`).join(", ")
  // What a column makes of a text and of a number says which affinity it has.
  const seen = names.map((_, index) => `typeof(c${index})`).join(" || ' ' || ")
  const setup = `CREATE TABLE t(${columns}); INSERT INTO t VALUES (${names.map(() => "'3.0'").join()}), (${names.map(() => "3").join()})`
  await withFile(setup, async (connection) => {
    const [result] = await connection.query(`SELECT ${seen} FROM t`)
    const expected = new Map([
      [typeNumbers.integer, ["integer", "integer"]],
      [typeNumbers.numeric, ["integer", "integer"]],
      [typeNumbers.real, ["real", "real"]],
      [typeNumbers.text, ["text", "text"]],
      [typeNumbers.blob, ["text", "integer"]],
    ] as [number, string[]][])
    const [texts = [], numbers = []] = (result?.rows ?? []).map(([row]) => (row ?? "").split(" "))
    for (const [index, name] of names.entries()) {
      same([texts[index], numbers[index]], expected.get(affinityOfName(name)), name)
    }
  })
})

/** What SQLite holds, in its own words: the class and the value of each row. */
async function heldBy(connection: SqliteConnection, table: string): Promise<readonly Value[]> {
  const sql = `SELECT typeof(v) || ' ' || coalesce(quote(v), '') FROM ${table} ORDER BY id`
  return (await connection.execute(sql, [])).rows.map(([value]) => value ?? null)
}

const integers = ["0", "-1", "9007199254740993", "9223372036854775807", "-9223372036854775808"]
const reals = ["3.0", "-0.5", "0.1", "1e21", "5e-324", "1.7976931348623157e308", "9e999", "-9e999"]
const blobs = ["x''", "x'00ff'", "x'3432'", "zeroblob(300)"]
const texts = ["''", "'it''s'", "'été 漢 🙂'", "'a' || char(0) || 'b'", "'2026-12-31 10:00:00'"]

/** The values that each column holds without a doubt, as SQL. */
const columns: readonly (readonly [declared: string, values: readonly string[]])[] = [
  ["INTEGER", [...integers, "3.5", "1e21", ...blobs, ...texts]],
  ["REAL", [...reals, ...blobs, ...texts]],
  ["DECIMAL(10,2)", [...integers, "3.5", "9e999", ...blobs, ...texts]],
  ["DATETIME", [...integers, "2461041.5", ...blobs, ...texts]],
  ["TEXT", [...texts, "'42'", "'3.0'", "'\\x00ff'", "'Infinity'"]],
  ["BLOB", [...integers, ...reals, ...blobs, ...texts]],
  ["", [...integers, ...reals, ...blobs, ...texts, "'042'", "'1.50'", "'\\x0'", "'\\xFF'"]],
  ["ANY", [...integers, "3.5", ...blobs, ...texts]],
]

/** Writes `values` in the rows of `t`, each one found by its id and by the value it had. */
async function edit(
  connection: SqliteConnection,
  typeOid: number,
  from: readonly Value[],
  to: readonly Value[],
): Promise<void> {
  const idType = connection.numbers.type("INTEGER")
  const result = await connection.executeAll(
    to.map((value, index) => ({
      sql: "UPDATE main.t SET v = ?1 WHERE id = ?2 AND v IS ?3",
      params: [value, String(index + 1), from[index] ?? null],
      paramTypes: [typeOid, idType, typeOid],
      expectedRows: 1,
    })),
  )
  assert.ok(result.ok, result.ok ? "" : `row ${result.failedAt}: ${from[result.failedAt ?? 0]}`)
}

for (const [declared, held] of columns) {
  test(`the values of a column declared as "${declared}" come back unchanged after an edit`, async () => {
    const values = [...held, "NULL"]
    const rows = values.map((value) => `(${value})`).join(", ")
    const setup = `CREATE TABLE t(id INTEGER PRIMARY KEY, v ${declared}); INSERT INTO t(v) VALUES ${rows}`
    await withFile(setup, async (connection) => {
      const before = await heldBy(connection, "t")
      const read = await connection.execute("SELECT v FROM t ORDER BY id", [])
      const original = read.rows.map(([value]) => value ?? null)
      const typeOid = connection.numbers.type(declared)
      // Nothing is locked, so each value means what it looks like.
      assert.equal(read.fields[0]?.typeOid, typeOid)

      const other = original.map((): Value => "other")
      await edit(connection, typeOid, original, other)
      same(
        await heldBy(connection, "t"),
        other.map(() => "text 'other'"),
      )
      await edit(connection, typeOid, other, original)
      same(await heldBy(connection, "t"), before)

      // What the review shows is what was sent.
      for (const [index, value] of original.entries()) {
        const shown = `UPDATE t SET v = ${literal(value, typeOid)} WHERE id = ${index + 1}`
        await connection.query(shown)
      }
      same(await heldBy(connection, "t"), before)
    })
  })
}

test("ANY keeps every value as it is in a STRICT table", async () => {
  const values = ["3.0", "42", "x'00'", "'été'"]
  const setup = `CREATE TABLE t(id INTEGER PRIMARY KEY, v ANY) STRICT; INSERT INTO t(v) VALUES ${values.map((value) => `(${value})`).join()}`
  await withFile(setup, async (connection) => {
    const before = await heldBy(connection, "t")
    const { rows } = await connection.execute("SELECT v FROM t ORDER BY id", [])
    const original = rows.map(([value]) => value ?? null)
    same(original, ["3.0", "42", "\\x00", "été"])
    const other = original.map((): Value => null)
    await edit(connection, typeNumbers.any, original, other)
    await edit(connection, typeNumbers.any, other, original)
    same(await heldBy(connection, "t"), before)
  })
})

/** The locks of the only column of a statement. */
async function locksOf(connection: SqliteConnection, sql: string): Promise<(string | null)[]> {
  const { fields, rows } = await connection.execute(sql, [])
  const registry = createTypeRegistry(connection.types)
  const typeOid = fields[0]?.typeOid ?? 0
  return rows.map(([value]) =>
    value === null || value === undefined ? null : registry.lockOf(typeOid, value),
  )
}

test("a text that is not UTF-8 is locked, and says why", async () => {
  const setup = `CREATE TABLE t(v TEXT, b BLOB);
    INSERT INTO t VALUES (CAST(x'61ff62' AS TEXT), x'61ff62'), (CAST(x'c3' AS TEXT), x'c3'), ('été', NULL)`
  await withFile(setup, async (connection) => {
    const [first, second, third] = await locksOf(connection, "SELECT v FROM t")
    assert.match(first ?? "", /^its text has the character \uFFFD.* not UTF-8/)
    assert.equal(second, first)
    assert.equal(third, null)
    // The same bytes are no text here.
    same(await locksOf(connection, "SELECT b FROM t"), [null, null, null])
  })
})

test("a value that looks like one of another class is locked, and the others of its column are not", async () => {
  const setup = `CREATE TABLE t(u, x TEXT, i INTEGER);
    INSERT INTO t VALUES ('42', x'00ff', '\\x00'), (42, 'name', 7), ('3.5', '\\xzz', 'abc'), ('abc', '42', NULL)`
  await withFile(setup, async (connection) => {
    const lockedIn = async (column: string) =>
      (await locksOf(connection, `SELECT ${column} FROM t`)).map((lock) => lock !== null)
    // 42 itself looks the same as the text, so it is locked too.
    same(await lockedIn("u"), [true, true, true, false])
    same(await lockedIn("x"), [true, false, false, false])
    same(await lockedIn("i"), [true, false, false, false])
    const [lock] = await locksOf(connection, "SELECT u FROM t")
    assert.match(lock ?? "", /^SQLite holds it in another way than it looks/)
  })
})

test("such a value is never overwritten, even when nobody asked for its lock", async () => {
  await withFile(
    "CREATE TABLE t(id INTEGER PRIMARY KEY, v); INSERT INTO t VALUES (1, '42')",
    async (connection) => {
      const result = await connection.executeAll([
        {
          sql: "UPDATE t SET v = ?1 WHERE id = ?2 AND v IS ?3",
          params: ["43", "1", "42"],
          paramTypes: [0, typeNumbers.integer, 0],
          expectedRows: 1,
        },
      ])
      assert.ok(!result.ok)
      assert.equal(result.rowCount, 0)
      same(await heldBy(connection, "t"), ["text '42'"])
    },
  )
})

test("a computed column has the type of its values", async () => {
  await withFile("CREATE TABLE t(a INTEGER, u)", async (connection) => {
    const typesOf = (fields: readonly Field[]) => fields.map(({ typeOid }) => typeOid)
    const typed = async (sql: string) => typesOf((await connection.execute(sql, [])).fields)
    const { any, integer, real, text, blob, numeric } = typeNumbers
    same(await typed("SELECT count(*), 1.0, 'a', x'00', NULL, '42' FROM t"), [
      ...[integer, real, text, blob, any, text],
    ])
    same(await typed("SELECT 1 AS v UNION ALL SELECT 1.5"), [numeric])
    same(await typed("SELECT 1 AS v UNION ALL SELECT NULL"), [integer])
    same(await typed("SELECT 1 AS v UNION ALL SELECT 'a'"), [any])
    same(await typed("SELECT 1 AS v UNION ALL SELECT '1'"), [any + heldOtherwise])
    // A column of a table has the type that the table declares, or none, whatever it holds.
    await connection.query("INSERT INTO t VALUES ('abc', 1)")
    same(await typed("SELECT a, u FROM t"), [integer, any])

    // A filter on a computed column finds its value.
    const { fields, rows } = await connection.execute("SELECT count(*) AS n FROM t", [])
    const condition = literal(rows[0]?.[0] ?? null, fields[0]?.typeOid ?? 0)
    const filtered = `SELECT * FROM (SELECT count(*) AS n FROM t) AS q WHERE n = ${condition}`
    assert.equal((await connection.execute(filtered, [])).rows.length, 1)
  })
})

test("the same statement of a list tells what all its rows hold", async () => {
  await withFile("CREATE TABLE t(u)", async (connection) => {
    const sql = "INSERT INTO t VALUES (?1) RETURNING u"
    const listed = (value: Value, type: number) => ({
      sql,
      params: [value],
      paramTypes: [type],
      expectedRows: 1,
    })
    const result = await connection.executeAll([
      listed("42", typeNumbers.any),
      listed("42", typeNumbers.text),
    ])
    assert.ok(result.ok)
    same(
      result.results.map(({ fields }) => fields[0]?.typeOid),
      [heldOtherwise, heldOtherwise],
    )
  })
})

test("every real number that is written is read back the same", () => {
  let seed = 1
  for (let count = 0; count < 20_000; count++) {
    seed = (seed * 48_271) % 2_147_483_647
    const value = (seed / 7) * 10 ** ((seed % 600) - 300)
    const text = realText(value)
    assert.equal(Number(text), value)
    assert.equal(classOf(text, typeNumbers.any), "real", text)
  }
  assert.equal(declaredOf(typeNumbers.text + heldOtherwise), typeNumbers.text)
})
