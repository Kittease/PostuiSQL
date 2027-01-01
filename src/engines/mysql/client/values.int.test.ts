// A table of every type, on two versions of MySQL and two of MariaDB: each value is typed, written,
// read, found again, edited and found again, with the statements of the change queue.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { errorOf, readValue, same } from "../../../../test/helpers/connection.ts"
import {
  type LoginServer,
  onEach,
  rootPassword,
  useLoginServers,
} from "../../../../test/helpers/login-servers.ts"
import {
  type Connection,
  type Dialect,
  RefusedError,
  type Row,
  type TypeRegistry,
  type Value,
} from "../../../core/index.ts"
import { type Part, render, separate } from "../../../db/change-parts.ts"
import { mariadbDialect } from "../../mariadb/dialect.ts"
import { mariadbTypes } from "../../mariadb/types.ts"
import { mysqlDialect } from "../dialect.ts"
import { mysqlTypes } from "../types.ts"
import { assignedParts, sameKeyParts, sameValueParts } from "../value-parts.ts"
import { openConnection } from "./connection.ts"
import { declareColumn } from "./origins.ts"

/** A type, with two values as they are typed, and as they are read. */
interface Sample {
  /** The type as `CREATE TABLE` has it. */
  readonly type: string
  readonly typed: string
  readonly read: string
  /** The value that replaces the first one. */
  readonly edited: string
  readonly readAgain: string
  /** The name of the type for the interface, when it is not `type`. */
  readonly name: string
}

function sample(type: string, typed: string, edited: string, name = type): Sample {
  return { type, typed, read: typed, edited, readAgain: edited, name }
}

/** A sample whose values are not read as they were typed. */
function rewritten(
  type: string,
  [typed, read]: readonly [string, string],
  [edited, readAgain]: readonly [string, string],
  name = type,
): Sample {
  return { type, typed, read, edited, readAgain, name }
}

/** A point as the servers store it: no SRID, then its WKB. */
const point = (x: string, y: string) => `\\x000000000101000000${x}${y}`
const one = "000000000000f03f"
const two = "0000000000000040"

// The second value is always near the first one, to show that only the exact one is found.
const common: readonly Sample[] = [
  sample("tinyint", "-128", "-127"),
  sample("tinyint unsigned", "255", "254"),
  rewritten("tinyint(1)", ["true", "t"], ["no", "f"], "boolean"),
  rewritten("boolean", ["5", "5"], ["1", "t"]),
  sample("smallint", "-32768", "32767"),
  sample("smallint unsigned", "65535", "65534"),
  sample("mediumint", "-8388608", "-8388607"),
  sample("mediumint unsigned", "16777215", "16777214"),
  sample("int", "-2147483648", "-2147483647"),
  sample("int unsigned", "4294967295", "4294967294"),
  rewritten("int(5) unsigned zerofill", ["42", "00042"], ["43", "00043"], "int unsigned"),
  sample("bigint", "-9223372036854775808", "-9223372036854775807"),
  sample("bigint unsigned", "18446744073709551615", "18446744073709551614"),
  sample("decimal(10,2)", "-12345678.90", "-12345678.91"),
  sample(
    "decimal(65,30)",
    "12345678901234567890123456789012345.123456789012345678901234567890",
    "12345678901234567890123456789012345.123456789012345678901234567891",
  ),
  sample("float", "0.1", "0.10000001"),
  rewritten("float", ["16777216", "16777216"], ["3.4028235e38", "3.4028235e+38"]),
  rewritten("float(7,2)", ["1.5", "1.50"], ["1.51", "1.51"], "float"),
  sample("double", "0.1", "0.10000000000000002"),
  rewritten("double", ["1e300", "1e+300"], ["-0.5e-7", "-5e-8"]),
  rewritten("double(7,2)", ["1.5", "1.50"], ["1.51", "1.51"], "double"),
  sample("bit(1)", "1", "0"),
  rewritten("bit(10)", ["101", "0000000101"], ["0b111", "0000000111"]),
  sample("bit(64)", "1".repeat(64), `${"1".repeat(63)}0`),
  sample("date", "2026-12-31", "2026-12-30"),
  sample("time", "-838:59:59", "-838:59:58"),
  sample("time(6)", "10:20:30.123456", "10:20:30.123457"),
  sample("datetime", "2026-12-31 10:20:30", "2026-12-31 10:20:31"),
  sample("datetime(6)", "2026-12-31 10:20:30.123456", "2026-12-31 10:20:30.123457"),
  rewritten(
    "timestamp(3) null",
    ["2026-12-31 10:20:30.123", "2026-12-31 10:20:30.123"],
    ["2026-12-31", "2026-12-31 00:00:00.000"],
    "timestamp(3)",
  ),
  sample("year", "2026", "0000"),
  sample("char(5)", "abc", "ABC"),
  sample("varchar(20)", "é 🐬'\\", "e 🐬'\\"),
  sample("varchar(21)", "a", "a "),
  sample("varchar(22) character set latin1", "é", "É", "varchar(22)"),
  sample("tinytext", "a", "A"),
  sample("text", "", " "),
  sample("mediumtext", "a\nb", "a\n\nb"),
  sample("longtext", "\\x41", "A"),
  sample("binary(2)", "\\x0000", "\\x0001"),
  sample("varbinary(20)", "\\x00ff27", "\\x"),
  sample("tinyblob", "\\x61", "\\x41"),
  sample("blob", "\\x", "\\x00"),
  sample("mediumblob", "\\xc328", "\\xc329"),
  sample("longblob", "\\x5c", "\\x27"),
  rewritten("enum('Small','it''s','a,b')", ["small", "Small"], ["it's", "it's"], "enum"),
  rewritten("set('a','b','c')", ["c,a", "a,c"], ["", ""], "set"),
  rewritten(
    "json",
    ['{"a": 1, "b": [true, null, "é"]}', '{"a": 1, "b": [true, null, "é"]}'],
    ['{"a": 1.5, "b": [true, null, "e"]}', '{"a": 1.5, "b": [true, null, "e"]}'],
  ),
  sample("point", point(one, two), point(two, one), "geometry"),
  sample("geometry", point(one, one), point(one, two)),
]

const ofMariadb: readonly Sample[] = [
  sample("uuid", "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11", "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a12"),
  sample("inet4", "192.168.0.1", "192.168.0.2"),
  sample("inet6", "2001:db8::1", "::1"),
]

/** Only the last version of each has it. MariaDB gives it the type of any bytes. */
const vector = (name: string) =>
  sample("vector(2)", "\\x0000803f00000040", "\\x0000803f0000803f", name)

function samplesOf({ version: { image, isMariaDb } }: LoginServer): readonly Sample[] {
  const samples = [...common, ...(isMariaDb ? ofMariadb : [])]
  if (image === "mysql:9") {
    return [...samples, vector("vector")]
  }
  return image === "mariadb:11" ? [...samples, vector("varbinary(8)")] : samples
}

function dialectOf({ version }: LoginServer): Dialect {
  return version.isMariaDb ? mariadbDialect : mysqlDialect
}

function typesOf({ version }: LoginServer): TypeRegistry {
  return version.isMariaDb ? mariadbTypes() : mysqlTypes()
}

async function withConnection(
  server: LoginServer,
  use: (connection: Connection) => Promise<void>,
  readOnly = false,
): Promise<void> {
  const connection = await openConnection(
    {
      host: "localhost",
      port: server.port,
      database: "shop",
      user: "root",
      sslMode: "require",
      sslRootCert: null,
      readOnly,
    },
    rootPassword,
    { dialect: dialectOf(server), allowCleartextPassword: true, timeoutMs: 120_000 },
  )
  try {
    await use(connection)
  } finally {
    await connection.close()
  }
}

/** Runs a statement made of parts, and tells how many rows it changed or gave. */
async function count(
  connection: Connection,
  dialect: Dialect,
  parts: readonly Part[],
): Promise<number | null> {
  const { sql, params } = render(parts, dialect)
  const { rowCount } = await connection.execute(sql, params)
  return rowCount
}

/** Takes a column of the type through all that the app does with its values. */
async function checkType(
  connection: Connection,
  server: LoginServer,
  { type, typed, read, edited, readAgain, name }: Sample,
  table: string,
): Promise<void> {
  const dialect = dialectOf(server)
  const types = typesOf(server)
  await connection.query(`CREATE TABLE ${table} (id INT PRIMARY KEY, c ${type})`)
  const declared = await readValue(
    connection,
    `SELECT COLUMN_TYPE FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = 'shop' AND TABLE_NAME = '${table}' AND COLUMN_NAME = 'c'`,
  )
  // MariaDB writes its JSON as the text that it is.
  const isJsonText = type === "json" && server.version.isMariaDb
  const number = declareColumn("shop", table, "c", isJsonText ? "json" : (declared ?? ""))
  const codec = types.codec(number)
  const assign = (value: Value) => assignedParts("c", value, number)
  const match = (value: Value) => sameValueParts("c", "c", value, number)
  const readCell = async (id: string) => {
    const { rows, fields } = await connection.execute(`SELECT c FROM ${table} WHERE id = ?`, [id])
    return { value: rows[0]?.[0], field: fields[0] }
  }
  const found = (value: Value) =>
    count(connection, dialect, [`SELECT id FROM ${table} WHERE `, ...match(value)])

  // Another row has NULL, and is never found with a value.
  for (const [id, value] of [["1", codec.encode(typed)] as const, ["2", null] as const]) {
    const parts = separate([[id], assign(value)], ", ")
    assert.equal(
      await count(connection, dialect, [`INSERT INTO ${table} VALUES (`, ...parts, ")"]),
      1,
    )
  }
  const first = await readCell("1")
  assert.equal(first.value, read)
  assert.ok(first.field !== undefined)
  // The result and the catalog agree, except where MariaDB tells less of a column than of its type.
  if (name !== "varbinary(8)") {
    assert.equal(first.field.typeOid, number)
  }
  assert.equal(types.nameOf(first.field), name)
  same([types.lockOf(number, read), types.lockOf(number, readAgain)], [null, null])
  same([await found(read), await found(codec.encode(edited)), await found(null)], [1, 0, 1])

  const edit = (from: Value, to: Value) =>
    count(connection, dialect, [
      `UPDATE ${table} SET c = `,
      ...assign(to),
      " WHERE ",
      ...sameKeyParts("id", "id", "1", 3),
      " AND ",
      ...match(from),
    ])
  // A change based on another value than the one of the row touches nothing.
  assert.equal(await edit(codec.encode(edited), null), 0)
  assert.equal(await edit(read, codec.encode(edited)), 1)
  assert.equal((await readCell("1")).value, readAgain)
  same([await found(readAgain), await found(read)], [1, 0])
  // What was read is a value that can be written again.
  assert.equal(await edit(readAgain, codec.encode(read)), 1)
  assert.equal((await readCell("1")).value, read)

  // A filter on the value finds the row too, with what its type can be compared with.
  if (types.operators(number).includes("=")) {
    const literal = dialect.literal(read, number, "condition")
    const sql = `SELECT COUNT(*) FROM ${table} WHERE c = ${literal}`
    assert.equal(await readValue(connection, sql), "1", sql)
  }
}

describe("values", () => {
  const servers = useLoginServers((server) => {
    server.run("CREATE DATABASE shop")
  })

  test("a table of every type reads, edits and matches again", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        const failures: string[] = []
        for (const [index, one] of samplesOf(server).entries()) {
          try {
            await checkType(connection, server, one, `type_${index}`)
          } catch (error) {
            failures.push(`${one.type}: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
        assert.equal(failures.join("\n\n"), "")
      })
    })
  })

  test("a float keeps its digits without a parameter, in a result and in a portal", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        await connection.query(`CREATE TABLE floats (id INT PRIMARY KEY, f FLOAT);
          INSERT INTO floats VALUES (1, 16777215), (2, 1.2345678)`)
        const sql = "SELECT f FROM floats ORDER BY id"
        const exact: readonly Row[] = [["16777215"], ["1.2345678"]]
        same((await connection.execute(sql, [])).rows, exact)
        const portal = await connection.openPortal(sql, [])
        same((await portal.fetch(5)).rows, exact)
        await portal.close()
        if (server.version.isMariaDb) {
          const inserted = await connection.execute(
            "INSERT INTO floats VALUES (3, 16777215) RETURNING f",
            [],
          )
          same(inserted.rows, [["16777215"]])
        }
        // What cannot be prepared still runs.
        await connection.execute("LOCK TABLES floats READ", [])
        await connection.execute("UNLOCK TABLES", [])
      })
    })
  })

  test("values that no longer can be written are read and found", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        const dialect = dialectOf(server)
        await connection.query(`SET sql_mode = '';
          CREATE TABLE old (id INT PRIMARY KEY, a DATE, b DATETIME, c DATE, d ENUM('x'));
          INSERT INTO old VALUES (1, '0000-00-00', '0000-00-00', '2026-02-00', 'nope');
          SET sql_mode = DEFAULT`)
        const { rows, fields } = await connection.execute("SELECT a, b, c, d FROM old", [])
        const row = rows[0] ?? []
        same([...row], ["0000-00-00", "0000-00-00 00:00:00", "2026-02-00", ""])
        for (const [index, { name, typeOid }] of fields.entries()) {
          const match = sameValueParts(name, name, row[index] ?? null, typeOid)
          assert.equal(await count(connection, dialect, ["SELECT 1 FROM old WHERE ", ...match]), 1)
          // So their row can be repaired or deleted.
          assert.equal(typesOf(server).lockOf(typeOid, row[index] ?? ""), null)
        }
      })
    })
  })

  test("values that would be lost are locked", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        const types = typesOf(server)
        const { isMariaDb } = server.version
        const lost: [type: string, value: string, stored: string, lock: RegExp][] = [
          // Half of a surrogate pair, then a code that has no character.
          ["VARCHAR(5) CHARACTER SET ucs2", "_binary X'D800'", "D800", /^its text has/],
          ["VARCHAR(5) CHARACTER SET tis620", "_binary X'DB'", "DB", /^its text has/],
        ]
        if (isMariaDb) {
          lost.push(["VARCHAR(5)", "_binary X'EDA080'", "EDA080", /^its text has/])
        } else {
          lost.push([
            "JSON",
            "JSON_ARRAY(CAST(X'0001' AS BINARY))",
            "BLOB",
            /^its JSON holds binary data/,
          ])
        }
        for (const [index, [type, value, stored, lock]] of lost.entries()) {
          const table = `lost_${index}`
          await connection.query(
            `CREATE TABLE ${table} (c ${type}); INSERT INTO ${table} VALUES (${value})`,
          )
          const { rows, fields } = await connection.execute(`SELECT c FROM ${table}`, [])
          const read = rows[0]?.[0] ?? ""
          const typeOid = fields[0]?.typeOid ?? 0
          assert.match(types.lockOf(typeOid, read) ?? "", lock, type)
          // What the lock is for: the value is another one once it is written back.
          const held = type === "JSON" ? "JSON_TYPE(JSON_EXTRACT(c, '$[0]'))" : "HEX(c)"
          const now = `SELECT ${held} FROM ${table}`
          assert.equal(await readValue(connection, now), stored)
          await connection.execute(`UPDATE ${table} SET c = ?`, [read])
          assert.notEqual(await readValue(connection, now), stored)
        }
      })
    })
  })

  test("the time of the server is written for now", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        const dialect = dialectOf(server)
        await connection.query("CREATE TABLE moments (a DATETIME(6), b TIMESTAMP NULL)")
        const types = typesOf(server)
        const a = types.oid("datetime") ?? 0
        const b = types.oid("timestamp") ?? 0
        const values = separate(
          [
            assignedParts("a", types.codec(a).encode("now"), a),
            assignedParts("b", types.codec(b).encode("now"), b),
          ],
          ", ",
        )
        await count(connection, dialect, ["INSERT INTO moments VALUES (", ...values, ")"])
        const sql =
          "SELECT COUNT(*) FROM moments WHERE a > NOW() - INTERVAL 1 HOUR AND b IS NOT NULL"
        assert.equal(await readValue(connection, sql), "1")
      })
    })
  })

  test("the labels of a column follow what the catalog says", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        const types = typesOf(server)
        // The labels go by the name of the column, and the four servers are in one process.
        const table = `labels_${server.port}`
        await connection.query(`CREATE TABLE ${table} (size ENUM('a','b'))`)
        const typeOf = async () => {
          const { fields } = await connection.execute(`SELECT size AS s FROM ${table}`, [])
          return fields[0]?.typeOid ?? 0
        }
        assert.equal(types.labels(await typeOf()), null)
        declareColumn("shop", table, "size", "enum('a','b')")
        same([...(types.labels(await typeOf()) ?? [])], ["a", "b"])
        declareColumn("shop", table, "size", "enum('a','b','c')")
        same([...(types.labels(await typeOf()) ?? [])], ["a", "b", "c"])
        declareColumn("shop", table, "size", "varchar(5)")
        assert.equal(types.labels(await typeOf()), null)
      })
    })
  })

  test("values are checked in a read-only session too", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        await connection.query(`CREATE TABLE looked (id INT PRIMARY KEY, name VARCHAR(20));
          INSERT INTO looked VALUES (0, 'zero')`)
      })
      await withConnection(
        server,
        async (connection) => {
          const error = await errorOf(
            connection.execute("SELECT * FROM looked WHERE id = ?", ["abc"]),
          )
          assert.ok(error instanceof RefusedError, String(error))
          const sql = "SELECT id FROM looked WHERE name = ?"
          const { rows } = await connection.execute(sql, ["zero"])
          same([...(rows[0] ?? [])], ["0"])
          assert.equal(connection.transactionState, "idle")
        },
        true,
      )
    })
  })

  test("a text is not read as the number 0", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection) => {
        await connection.query(`CREATE TABLE zero (
            id INT PRIMARY KEY, n DECIMAL(5, 2), made DATE, name VARCHAR(20), done BOOLEAN, y YEAR);
          INSERT INTO zero VALUES (0, 0, '2026-12-31', 'abc', FALSE, '0000')`)
        const refused: [sql: string, values: Value[], message: RegExp][] = [
          ["DELETE FROM zero WHERE id = ?", ["abc"], /^\$1: "abc" is not a valid integer\./],
          ["DELETE FROM zero WHERE zero.id IN (5, ?)", ["abc"], /integer/],
          ["UPDATE zero SET name = ? WHERE ? = id", ["x", "abc"], /^\$2: "abc"/],
          ["UPDATE zero z SET z.name = 'x' WHERE z.n BETWEEN ? AND ?", ["0", "a"], /^\$2: "a"/],
          ["DELETE FROM zero WHERE y = ?", ["abc"], /integer/],
          ["SELECT * FROM zero WHERE made > ?", ["31/12/2026"], /date/],
        ]
        for (const [sql, values, message] of refused) {
          const error = await errorOf(connection.execute(sql, values))
          assert.ok(error instanceof RefusedError && message.test(error.message), String(error))
        }
        same(
          [...((await connection.execute("SELECT * FROM zero", [])).rows[0] ?? [])],
          ["0", "0.00", "2026-12-31", "abc", "f", "0000"],
        )
        const change = "UPDATE zero SET done = ? WHERE name = ? AND id = ?"
        assert.equal((await connection.execute(change, ["true", "abc", "0"])).rowCount, 1)
        assert.equal(await readValue(connection, "SELECT done FROM zero"), "t")
      })
    })
  })
})
