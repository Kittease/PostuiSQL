// Imports the rows of a source through COPY, and by INSERT where COPY is not for the table. What any
// import does is in `src/db/import.int.test.ts`, which goes through COPY too.
// `test/connection-native.int.test.ts` compiles this file and runs it again as a native executable.

import assert from "node:assert/strict"
import { test } from "node:test"
import {
  connectionsTo,
  errorOf,
  pgErrorOf,
  readValue,
  same,
} from "../../../test/helpers/connection.ts"
import { createTestDatabase } from "../../../test/helpers/db.ts"
import { usedMemory } from "../../../test/helpers/memory.ts"
import type { Connection } from "../../core/connection.ts"
import {
  type ImportFailure,
  type ImportOptions,
  type ImportProgress,
  type ImportResult,
  type RowSource,
  sourceOf,
} from "../../core/import.ts"
import type { Row } from "../../core/result.ts"
import { createCatalogService } from "./catalog.ts"
import { createDataService } from "./data.ts"

const db = createTestDatabase()
const { targetWith, withConnection } = connectionsTo(db)
const catalog = createCatalogService()
const data = createDataService(catalog)

function connected(use: (connection: Connection) => Promise<void>): Promise<void> {
  return withConnection(targetWith(), use)
}

/** Imports rows in every column of a table of `public`. */
async function importInto(
  connection: Connection,
  table: string,
  source: RowSource,
  options: ImportOptions = {},
): Promise<ImportResult> {
  const { relations } = await catalog.refresh(connection)
  const relation = relations.find(({ schema, name }) => schema === "public" && name === table)
  assert.ok(relation !== undefined, table)
  const { columns } = relation
  return data.importRows(connection, { relation, columns, rows: source }, options)
}

/** That many rows, given 700 at a time, as a file does not end its parts where a COPY ends. */
function generated(count: number, rowAt: (row: number) => Row): RowSource {
  return {
    open: () => {
      let given = 0
      return {
        next: () => {
          const size = Math.min(700, count - given)
          const rows = Array.from({ length: size }, (_, index) => rowAt(given + index + 1))
          given += size
          return size === 0 ? null : rows
        },
        close: () => {
          given = count
        },
      }
    },
  }
}

async function failureOf(result: Promise<ImportResult>): Promise<ImportFailure> {
  const outcome = await result
  assert.ok(!outcome.ok, "It was accepted.")
  return outcome
}

/** Keeps the start of each statement that adds rows to a table. */
function watch(table: string): void {
  db.psql(`
    CREATE TABLE IF NOT EXISTS seen (statement text);
    TRUNCATE seen;
    CREATE OR REPLACE FUNCTION see() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
    BEGIN INSERT INTO seen VALUES (left(current_query(), 4)); RETURN NULL; END $$;
    CREATE TRIGGER see BEFORE INSERT ON ${table} FOR EACH STATEMENT EXECUTE FUNCTION see()`)
}

const seen = () => db.psql("SELECT statement, count(*) FROM seen GROUP BY statement")

test("the rows go through COPY, 10,000 in each", async () => {
  await connected(async (connection) => {
    db.psql("CREATE TABLE copied (id int PRIMARY KEY, note text)")
    watch("copied")
    const progress: ImportProgress[] = []
    const rows = generated(25_300, (row) => [String(row), row % 2 === 0 ? null : `n${row}`])
    const result = await importInto(connection, "copied", rows, {
      onProgress: (one) => {
        progress.push(one)
      },
    })
    same(result, { ok: true, count: 25_300 })
    assert.equal(
      db.psql("SELECT count(*), sum(id), count(note) FROM copied"),
      "25300|320057650|12650",
    )
    assert.equal(seen(), "COPY|3")
    same(
      progress.map(({ rows: done }) => done),
      [...Array.from({ length: 50 }, (_, index) => (index + 1) * 500), 25_300],
    )
  })
})

test("a source without rows writes nothing", async () => {
  await connected(async (connection) => {
    db.psql("CREATE TABLE untouched (id int)")
    watch("untouched")
    same(await importInto(connection, "untouched", sourceOf([])), { ok: true, count: 0 })
    assert.equal(seen(), "")
  })
})

test("every character is kept, and a line is a row whatever its values have", async () => {
  await connected(async (connection) => {
    db.psql("CREATE TABLE texts (id int CHECK (id <> 9), a text, b text)")
    const values = [
      "",
      "\\N",
      "\\.",
      "a\tb",
      "two\nlines\r\n",
      "back\\slash\\",
      '"é"\u{1F418}',
      null,
    ]
    const rows = values.map((value, index): Row => [String(index + 1), value, "end"])
    same(await importInto(connection, "texts", sourceOf(rows)), { ok: true, count: 8 })
    const [read] = await connection.query("SELECT * FROM texts ORDER BY id")
    same(read?.rows ?? [], rows)
    const refused = [...rows, ["9", "a\nb", "x"], ["10", null, null]]
    const failure = await failureOf(importInto(connection, "texts", sourceOf(refused)))
    same([failure.firstRow, failure.lastRow, failure.column], [9, 9, null])
    assert.match(failure.message, /violates check constraint "texts_id_check"\.$/)
  })
})

test("a key that no other table has is found in the file, far from its start", async () => {
  await connected(async (connection) => {
    db.psql(`
      CREATE TABLE parents (a int, b text, code char(3) UNIQUE, PRIMARY KEY (a, b));
      INSERT INTO parents VALUES (1, 'x, y', 'FR');
      CREATE TABLE children (id int, a int, b text, code char(3) REFERENCES parents (code),
        FOREIGN KEY (a, b) REFERENCES parents)`)
    const rowsWith = (bad: Row) =>
      generated(23_000, (row) => (row === 17_001 ? bad : [String(row), "1", "x, y", "FR"]))
    const phases = new Set<string>()
    const pair = await failureOf(
      importInto(connection, "children", rowsWith(["0", "1", "y", "FR"]), {
        onProgress: ({ phase }) => {
          phases.add(phase)
        },
      }),
    )
    same([pair.firstRow, pair.lastRow, pair.column], [17_001, 17_001, "a, b"])
    assert.match(pair.message, /Key \(a, b\)=\(1, y\) is not present in table "parents"\.$/)
    same([...phases], ["writing", "locating"])
    // The server writes `ZZ ` for the `ZZ` of the file, so the rows are sent again to find it.
    const padded = await failureOf(
      importInto(connection, "children", rowsWith(["0", "1", "x, y", "ZZ"])),
    )
    same([padded.firstRow, padded.lastRow, padded.column], [17_001, 17_001, "code"])
    assert.equal(db.psql("SELECT count(*) FROM children"), "0")
    assert.equal(connection.transactionState, "idle")
  })
})

test("a row can refer to another one further in the file", async () => {
  await connected(async (connection) => {
    db.psql("CREATE TABLE staff (id int PRIMARY KEY, chief int REFERENCES staff)")
    const staff = (bad: number) =>
      generated(2000, (row) => [String(row), row === bad ? "9999" : row === 5 ? "1900" : null])
    const failure = await failureOf(importInto(connection, "staff", staff(700)))
    same([failure.firstRow, failure.lastRow, failure.column], [700, 700, "chief"])
    same(await importInto(connection, "staff", staff(0)), { ok: true, count: 2000 })
  })
})

test("what a trigger refuses after the rows are there is found too", async () => {
  await connected(async (connection) => {
    db.psql(`
      CREATE TABLE late (id int);
      CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.id = 12345 THEN RAISE 'not this one'; END IF; RETURN NULL; END $$;
      CREATE TRIGGER refuse AFTER INSERT ON late FOR EACH ROW EXECUTE FUNCTION refuse()`)
    const rows = generated(15_000, (row) => [String(row)])
    const failure = await failureOf(importInto(connection, "late", rows))
    same([failure.firstRow, failure.lastRow, failure.column], [12_345, 12_345, null])
    assert.equal(failure.message, "not this one.")
    assert.equal(db.psql("SELECT count(*) FROM late"), "0")
  })
})

test("a table with rules, or whose policies apply, receives INSERT statements", async () => {
  await connected(async (connection) => {
    db.psql(`
      CREATE TABLE ruled (id int);
      CREATE TABLE doubled (id int);
      CREATE RULE twice AS ON INSERT TO ruled DO ALSO INSERT INTO doubled VALUES (NEW.id)`)
    watch("ruled")
    const rows = generated(1200, (row) => [String(row)])
    same(await importInto(connection, "ruled", rows), { ok: true, count: 1200 })
    assert.equal(db.psql("SELECT count(*) FROM doubled"), "1200")
    assert.equal(seen(), "INSE|3")

    const member = db.createRole()
    db.psql(`
      CREATE TABLE guarded (id int);
      ALTER TABLE guarded ENABLE ROW LEVEL SECURITY;
      CREATE POLICY small ON guarded WITH CHECK (id < 2000);
      GRANT SELECT, INSERT ON guarded TO ${member}`)
    watch("guarded")
    try {
      await connection.query(`SET ROLE ${member}`)
      same(await importInto(connection, "guarded", rows), { ok: true, count: 1200 })
      const error = await pgErrorOf(importInto(connection, "guarded", sourceOf([["5000"]])))
      assert.match(error.message, /row-level security/)
    } finally {
      await connection.query("RESET ROLE")
    }
    assert.equal(db.psql("SELECT count(*) FROM guarded"), "1200")
    // The policies do not apply to the owner.
    assert.equal(seen(), "INSE|3")
    same(await importInto(connection, "guarded", sourceOf([["5000"]])), { ok: true, count: 1 })
    assert.match(seen(), /COPY\|1/)
  })
})

test("a source that fails in the middle writes nothing", async () => {
  await connected(async (connection) => {
    db.psql("CREATE TABLE broken (id int)")
    let closed = 0
    const source: RowSource = {
      open: () => {
        let page = 0
        return {
          next: () => {
            page++
            if (page === 15) {
              throw new Error("The file has changed.")
            }
            return Array.from({ length: 1000 }, (_, index): Row => [String(index)])
          },
          close: () => {
            closed++
          },
        }
      },
    }
    const error = await errorOf(importInto(connection, "broken", source))
    assert.equal(error instanceof Error ? error.message : "", "The file has changed.")
    assert.equal(closed, 1)
    assert.equal(await readValue(connection, "SELECT count(*) FROM broken"), "0")
  })
})

test("a million rows are imported in bounded memory", async () => {
  await connected(async (connection) => {
    db.psql(
      "CREATE TABLE many (id bigint, at timestamptz, label text, amount numeric(12,2), note text)",
    )
    const count = 1_000_000
    let bytes = 0
    const rows = generated(count, (row) => {
      const id = String(row)
      const values: Row = [id, "2026-12-30 12:00:00+00", `event number ${id}`, `${id}.50`, null]
      for (const value of values) {
        bytes += (value?.length ?? 0) + 1
      }
      return values
    })
    const before = usedMemory()
    let most = before
    const start = performance.now()
    const result = await importInto(connection, "many", rows, {
      onProgress: ({ rows: done }) => {
        if (done % 10_000 === 0) {
          most = Math.max(most, usedMemory())
        }
      },
    })
    const seconds = (performance.now() - start) / 1000
    const grown = most - before
    const size = bytes / 1024 / 1024
    console.log(
      `${size.toFixed(0)} MB of rows in ${seconds.toFixed(1)} s, ${grown.toFixed(0)} MB of memory more`,
    )
    same(result, { ok: true, count })
    assert.equal(await readValue(connection, "SELECT sum(id) FROM many"), "500000500000")
    // It may keep a page of the source and a piece of 64 kB. The text of all the rows is 58 MB.
    assert.ok(grown < 40, `${grown} MB more for ${size} MB of rows`)
  })
})
