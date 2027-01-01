// The windows of a statement, on two versions of MySQL and two of MariaDB.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { engineFor, withSubject } from "../../../test/engines/mysql/subject.ts"
import { errorOf, readValue, same } from "../../../test/helpers/connection.ts"
import { type LoginServer, onEach, useLoginServers } from "../../../test/helpers/login-servers.ts"
import {
  type Connection,
  type DataSource,
  isCancelled,
  type OpenOptions,
  RefusedError,
  type Row,
  ServerError,
  type Value,
} from "../../core/index.ts"
import { addCondition, addSort } from "../../sql/rewrite.ts"
import { openDataSource } from "./datasource.ts"

const size = 50
const rowCount = 1000

/**
 * Joins that the servers need minutes to count. Without a condition, MySQL 9 only multiplies how many
 * rows the tables have.
 */
const slow = `SELECT a.id FROM numbers AS a, numbers AS b, numbers AS c, numbers AS d
  WHERE a.f + b.f + c.f + d.f > 0`

describe("the rows of a statement", () => {
  const servers = useLoginServers((server) => {
    server.run(`CREATE DATABASE shop;
      USE shop;
      CREATE TABLE numbers (id INT PRIMARY KEY, grp INT NOT NULL, label VARCHAR(20), f FLOAT)`)
    const others = Array.from({ length: 9 }, (_, index) => ` UNION ALL SELECT ${index + 1}`)
    const digits = `(SELECT 0 AS n${others.join("")})`
    server.run(`USE shop;
      INSERT INTO numbers
        SELECT a.n + 10 * b.n + 100 * c.n + 1, a.n % 3, concat('n', a.n), 16777215
        FROM ${digits} AS a, ${digits} AS b, ${digits} AS c;
      CREATE TABLE pairs (a INT, b INT, note TEXT, PRIMARY KEY (a, b));
      INSERT INTO pairs SELECT id DIV 10, id % 10, label FROM numbers;
      CREATE TABLE loose (n INT);
      INSERT INTO loose SELECT id FROM numbers;
      CREATE VIEW every_number AS SELECT id, label FROM numbers;
      CREATE TABLE empty_one (id INT PRIMARY KEY)`)
  })

  const openOn = (
    server: LoginServer,
    connection: Connection,
    sql: string,
    params: readonly Value[] = [],
    options: OpenOptions = { windowSize: size },
  ): Promise<DataSource> =>
    openDataSource(connection, sql, params, options, engineFor(server.version.isMariaDb).dialect)

  const everyWindow = async (source: DataSource): Promise<Row[]> => {
    const rows: Row[] = []
    for (;;) {
      const window = await source.fetch(rows.length, size)
      rows.push(...window.rows)
      if (window.rows.length < size) {
        return rows
      }
    }
  }

  const everyRow = async (source: DataSource): Promise<Row[]> => {
    const rows: Row[] = []
    await source.readAll(async (page) => {
      rows.push(...page)
    })
    return rows
  }

  const withServer = (
    use: (server: LoginServer, connection: Connection) => Promise<void>,
  ): Promise<void> =>
    onEach(servers, (server) => withSubject(server, ({ connection }) => use(server, connection)))

  test("are the same in windows, in an export and in the count", async () => {
    await withServer(async (server, connection) => {
      for (const [sql, count, params] of [
        ["SELECT * FROM numbers", rowCount, []],
        ["SELECT label, id FROM shop.numbers AS n ORDER BY grp DESC", rowCount, []],
        ["SELECT * FROM numbers WHERE grp = ? ORDER BY label", 300, ["1"]],
        ["SELECT * FROM numbers WHERE grp = 1", 300, []],
        ["SELECT * FROM pairs ORDER BY b", rowCount, []],
        ["SELECT * FROM loose ORDER BY n DESC", rowCount, []],
        ["SELECT * FROM every_number ORDER BY label", rowCount, []],
        [
          "SELECT grp, count(*) AS many, id FROM numbers GROUP BY id, grp ORDER BY grp",
          rowCount,
          [],
        ],
        [
          "SELECT a.id, b.id FROM numbers AS a JOIN numbers AS b ON a.id = b.id ORDER BY a.grp",
          rowCount,
          [],
        ],
        ["SELECT id FROM numbers ORDER BY id LIMIT 120", 120, []],
        ["SELECT id, id FROM numbers ORDER BY id LIMIT 120", 120, []],
        ["(SELECT id FROM numbers ORDER BY id DESC LIMIT 70)", 70, []],
        ["WITH few AS (SELECT id FROM numbers) SELECT * FROM few ORDER BY id % 7", rowCount, []],
        ["SELECT id FROM numbers UNION ALL SELECT id + 1000 FROM numbers ORDER BY 1", 2000, []],
        [
          "SELECT id + 0.5 AS half, f, concat(label, '?') FROM numbers ORDER BY label",
          rowCount,
          [],
        ],
        ["SELECT * FROM empty_one", 0, []],
      ] as [string, number, Value[]][]) {
        const source = await openOn(server, connection, sql, params)
        const windows = await everyWindow(source)
        assert.equal(windows.length, count, sql)
        assert.equal(new Set(windows.map((row) => JSON.stringify(row))).size, count, sql)
        same(await everyRow(source), windows)
        source.refresh(() => null)
        assert.equal(await source.countRows(), count, sql)
        await source.close()
      }
    })
  })

  test("can be sorted and filtered as the grid does", async () => {
    await withServer(async (server, connection) => {
      const { dialect } = engineFor(server.version.isMariaDb)
      const sorted = addSort(
        "SELECT * FROM numbers",
        { kind: "column", column: "label", descending: true },
        dialect,
      )
      const filtered = addCondition(sorted, { kind: "raw", sql: "id > 990" }, dialect)
      const source = await openOn(server, connection, filtered)
      const { rows } = await source.fetch(0, size)
      same(
        rows.map(([id]) => id ?? null),
        ["1000", "999", "998", "997", "996", "995", "994", "993", "992", "991"],
      )
      await source.close()
    })
  })

  test("come exactly, with the names and the origins of their columns", async () => {
    await withServer(async (server, connection) => {
      const source = await openOn(server, connection, "SELECT f, id AS other FROM numbers AS n")
      const [float, other] = source.fields
      assert.equal(float?.name, "f")
      assert.equal(other?.name, "other")
      assert.ok((float?.tableOid ?? 0) > 0 && float?.tableOid === other?.tableOid)
      same((await source.fetch(rowCount - 1, size)).rows[0]?.[0] ?? null, "16777215")
      await source.close()
    })
  })

  test("are read again after a write", async () => {
    await withServer(async (server, connection) => {
      await connection.query("CREATE TABLE growing (id INT PRIMARY KEY)")
      await connection.query("INSERT INTO growing VALUES (1), (2)")
      const source = await openOn(server, connection, "SELECT * FROM growing")
      assert.equal(await source.countRows(), 2)
      await connection.query("INSERT INTO growing VALUES (0), (3)")
      source.refresh(() => null)
      same((await source.fetch(0, size)).rows, [["0"], ["1"], ["2"], ["3"]])
      assert.equal(await source.countRows(), 4)
      await connection.query("ALTER TABLE growing ADD more INT")
      assert.ok((await errorOf(everyRow(source))) instanceof RefusedError)
      await source.close()
    })
  })

  test("of a temporary table are read too", async () => {
    await withServer(async (server, connection) => {
      await connection.query(`CREATE TEMPORARY TABLE mine (id INT PRIMARY KEY);
        INSERT INTO mine SELECT id FROM numbers`)
      const source = await openOn(server, connection, "SELECT * FROM mine")
      assert.equal((await everyWindow(source)).length, rowCount)
      await source.close()
    })
  })

  test("come whole from a statement that cannot be read in windows", async () => {
    await withServer(async (server, connection) => {
      const shown = await openOn(server, connection, "SHOW TABLES")
      assert.ok((await shown.countRows()) >= 5)
      const error = await errorOf(openOn(server, connection, "SELECT * FORM numbers"))
      assert.ok(error instanceof ServerError)
      // The text of the user, and nothing of ours.
      assert.match(error.message, /FORM numbers|numbers/)
      assert.doesNotMatch(error.message, /LIMIT|postuisql/)
      assert.equal(await readValue(connection, "SELECT 1"), "1")
    })
  })

  test("can be given up, and the connection goes on in its transaction", async () => {
    await withServer(async (server, connection) => {
      await connection.query("CREATE TABLE kept (id INT PRIMARY KEY)")
      await connection.query("BEGIN")
      await connection.query("INSERT INTO kept VALUES (1)")
      const give = async (run: (signal: AbortSignal) => Promise<unknown>, what: string) => {
        const controller = new AbortController()
        const aborted = errorOf(run(controller.signal))
        setTimeout(() => controller.abort(), 50)
        assert.ok(isCancelled(await aborted), what)
        assert.equal(await readValue(connection, "SELECT 1"), "1", what)
      }
      const counted = `SELECT count(*) AS n FROM (${slow}) AS every_one`
      await give(
        (signal) => openOn(server, connection, counted, [], { windowSize: size, signal }),
        "the first window",
      )
      const source = await openOn(server, connection, slow)
      await give((signal) => source.countRows({ signal }), "the count")
      await give((signal) => source.fetch(900_000_000, size, { signal }), "a window")
      await give((signal) => source.readAll(async () => {}, { signal }), "an export")
      assert.equal((await source.fetch(0, size)).rows.length, size)
      await source.close()
      assert.equal(connection.transactionState, "in-transaction")
      await connection.query("COMMIT")
      assert.equal(await readValue(connection, "SELECT count(*) FROM kept"), "1")
    })
  })
})
