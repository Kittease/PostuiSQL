// The statements that `SHOW CREATE TABLE` gives, and what the server makes of them once a part is
// replaced.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { auditOf } from "../../../scripts/mysql.ts"
import type { DevelopmentServer } from "../../../scripts/servers.ts"
import type { Dialect } from "../../../src/core/index.ts"
import {
  addColumn,
  addConstraint,
  columnWith,
  readTableStatement,
  removeColumn,
  removeConstraint,
  type TableStatement,
} from "../../../src/sql/table-statement.ts"
import { createDatabaseOn } from "../../helpers/db.ts"
import { unchangedTexts } from "../../helpers/table-statements.ts"

/** What is checked, and how many tables the seed of this server has. */
export interface TableStatementChecks {
  readonly server: DevelopmentServer
  readonly dialect: Dialect
  readonly tables: number
}

const unusual = `CREATE TABLE unusual (
  id int NOT NULL AUTO_INCREMENT COMMENT 'a, (b',
  \`a,(b\` varchar(20) CHARACTER SET latin1 COLLATE latin1_bin NOT NULL DEFAULT 'a,(b'
    COMMENT 'it''s, (a) \\\\ "b" /* c */ -- d',
  at timestamp(3) NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3) COMMENT 'x',
  kind enum('a,b', '(c', 'd''e') DEFAULT 'a,b',
  total int DEFAULT (1 + (2 * 3)),
  computed int GENERATED ALWAYS AS (length(\`a,(b\`) + 1) VIRTUAL COMMENT 'gen',
  hidden int DEFAULT 4 INVISIBLE,
  filled bigint unsigned zerofill NOT NULL DEFAULT 1,
  ratio double DEFAULT -1.5,
  bits bit(3) DEFAULT b'101',
  PRIMARY KEY (id),
  UNIQUE KEY u (\`a,(b\`, id) COMMENT 'k, (',
  CONSTRAINT ck CHECK (filled > 0 AND total < 9)
) COMMENT 'a, (b' PARTITION BY HASH (id) PARTITIONS 2`

/** Declares the tests of a server. Call it once, at the top of a file. */
export function checkTableStatements({ server, dialect, tables }: TableStatementChecks): void {
  describe("the statements of the server", () => {
    const db = createDatabaseOn(server)
    const show = (table: string) => {
      const row = db.run(`SHOW CREATE TABLE ${table}`)
      return row.slice(row.indexOf("|") + 1)
    }
    const read = (table: string): TableStatement => {
      const statement = readTableStatement(show(table), dialect)
      assert.ok(statement !== null, table)
      return statement
    }
    const columnOf = (table: TableStatement, name: string) => {
      const column = table.columns.find((one) => one.name === name)
      assert.ok(column !== undefined, name)
      return column
    }
    const names = db
      .run(
        `SELECT concat('\`', table_schema, '\`.\`', table_name, '\`') AS name
         FROM information_schema.tables
         WHERE table_schema IN ('${db.name}', '${auditOf(db.name)}') AND table_type = 'BASE TABLE'`,
      )
      .split("\n")

    test("are the same once they are written again, for every table of the seed", () => {
      assert.equal(names.length, tables)
      for (const name of names) {
        const { columns } = unchangedTexts(show(name), dialect)
        const [schema = "", table = ""] = name.slice(1, -1).split("`.`")
        const expected = db.run(
          `SELECT column_name FROM information_schema.columns
           WHERE table_schema = '${schema}' AND table_name = '${table}' ORDER BY ordinal_position`,
        )
        assert.equal(columns.map((column) => column.name).join("\n"), expected)
      }
    })

    test("give a definition that MODIFY COLUMN takes, and that changes nothing", () => {
      db.run(unusual.replace(/ PARTITION BY .*$/, ""))
      for (const name of [...names.filter((one) => !one.includes("events")), "unusual"]) {
        const before = show(name)
        const table = unchangedTexts(before, dialect)
        const parts = table.columns.map(
          ({ start, end }) => `MODIFY COLUMN ${before.slice(start, end)}`,
        )
        db.run(`SET foreign_key_checks = 0; ALTER TABLE ${name} ${parts.join(", ")}`)
        assert.equal(show(name), before)
      }
      db.run("DROP TABLE unusual")
    })

    test("keep the comment, the collation and ON UPDATE of a column that changes", () => {
      db.run(unusual)
      const before = read("unusual")
      const text = columnWith(before, columnOf(before, "a,(b"), {
        name: null,
        type: "varchar(30)",
        nullable: true,
        default: { expression: null },
        dropsTextOptions: false,
      })
      const at = columnWith(before, columnOf(before, "at"), {
        name: "`moment`",
        type: "datetime(3)",
        nullable: false,
        default: { expression: "'2026-01-01'" },
        dropsTextOptions: false,
      })
      db.run(`ALTER TABLE unusual MODIFY COLUMN ${text}, CHANGE COLUMN at ${at}`)
      const after = show("unusual")
      assert.match(
        after,
        /`a,\(b` varchar\(30\) CHARACTER SET latin1 COLLATE latin1_bin DEFAULT NULL COMMENT 'it''s, \(a\)/,
      )
      assert.match(
        after,
        /`moment` datetime\(3\) NOT NULL DEFAULT '2026-01-01 00:00:00.000' ON UPDATE current_timestamp\(3\) COMMENT 'x'/i,
      )
      db.run("DROP TABLE unusual")
    })

    test("can lose and get a column and a constraint", () => {
      db.run(unusual)
      let table = read("unusual")
      const step = (sql: string) => {
        db.run(`DROP TABLE unusual; ${sql}`)
        table = read("unusual")
      }
      step(removeColumn(table, columnOf(table, "ratio")))
      const check = table.constraints.find(({ kind }) => kind === "check")
      assert.ok(check !== undefined)
      step(removeConstraint(table, check))
      step(addColumn(table, "`added` int DEFAULT 2"))
      step(addConstraint(table, "CONSTRAINT `new` CHECK (`added` > 1)"))
      assert.equal(table.columns.at(-1)?.name, "added")
      assert.deepEqual(
        table.constraints.map(({ kind, name }) => `${kind} ${name ?? "-"}`),
        ["primary-key -", "unique u", "check new"],
      )
      db.run("DROP TABLE unusual")
    })
  })
}
