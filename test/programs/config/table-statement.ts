// The parts of a `CREATE TABLE`, and its text after each change, for the engines that need them.
import type { Dialect } from "../../../src/core/index.ts"
import { mariadbDialect } from "../../../src/engines/mariadb/dialect.ts"
import { mysqlDialect } from "../../../src/engines/mysql/dialect.ts"
import { sqliteDialect } from "../../../src/engines/sqlite/dialect.ts"
import {
  addColumn,
  addConstraint,
  columnWith,
  readTableStatement,
  removeColumn,
  removeConstraint,
  replaceColumn,
} from "../../../src/sql/table-statement.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "table `t`",
  "same true",
  "column a,(b varchar(9) nullable false default 'a,('",
  "unique u in - a,(b at",
  "`at` text NOT NULL DEFAULT 'é漢🐘, (' ON UPDATE now(3) COMMENT 'x, é'",
  "column c,d text nullable false default ',)'",
  "check two in - ",
  "null",
]

const shown = `CREATE TABLE \`t\` (
  \`id\` int NOT NULL AUTO_INCREMENT,
  \`a,(b\` varchar(9) CHARACTER SET latin1 COLLATE latin1_bin NOT NULL DEFAULT 'a,(' COMMENT 'it''s (a',
  \`at\` timestamp(3) NULL DEFAULT NULL ON UPDATE now(3) COMMENT 'x, é',
  \`h\` int DEFAULT (1 + (2)) /*!80023 INVISIBLE */ CHECK (\`h\` > 0),
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`u\` (\`a,(b\`(3),\`at\`),
  CONSTRAINT \`fk\` FOREIGN KEY (\`id\`) REFERENCES \`o\` (\`x\`) ON DELETE SET NULL
) ENGINE=InnoDB COMMENT='é, ('`

const typed = `CREATE TABLE "é, (" ( -- the table, (
  id INTEGER CONSTRAINT pk PRIMARY KEY AUTOINCREMENT, -- the key, (漢🐘
  [c,d] text NOT NULL ON CONFLICT ABORT DEFAULT ',)' COLLATE nocase, /* e, ( */ e,
  -- about f
  f text DEFAULT(-1)CHECK(f <> ',)' AND /* ) */ f <> ')') REFERENCES o (x) ON DELETE CASCADE, -- f
  CONSTRAINT two UNIQUE ([c,d], e) CHECK (e <> ',') -- two
) STRICT`

function show(sql: string, dialect: Dialect): void {
  const table = readTableStatement(sql, dialect)
  if (table === null) {
    console.log("null")
    return
  }
  const { name, columns, constraints } = table
  console.log("table", sql.slice(name.start, name.end))
  for (const column of columns) {
    const { type, defaultValue, nullable } = column
    console.log(
      `column ${column.name} ${type === null ? "-" : sql.slice(type.start, type.end)}`,
      `nullable ${nullable}`,
      `default ${defaultValue === null ? "-" : sql.slice(defaultValue.start, defaultValue.end)}`,
    )
    const nothing = {
      name: null,
      type: null,
      nullable: null,
      default: null,
      dropsTextOptions: false,
    }
    console.log("same", replaceColumn(table, column, nothing) === sql)
    for (const dropsTextOptions of [false, true]) {
      const written = columnWith(table, column, {
        name: null,
        type: "text",
        nullable: !nullable,
        default: { expression: dropsTextOptions ? null : "'é漢🐘, ('" },
        dropsTextOptions,
      })
      console.log(written)
    }
    console.log(removeColumn(table, column))
  }
  for (const constraint of constraints) {
    const { kind, name, column, columns } = constraint
    console.log(kind, name ?? "-", "in", column ?? "-", columns.join(" "))
    console.log(removeConstraint(table, constraint))
  }
  console.log(addColumn(table, "added text"))
  console.log(addConstraint(table, "CHECK (1)"))
}

export async function run(): Promise<void> {
  show(shown, mysqlDialect)
  show(shown, mariadbDialect)
  show(typed, sqliteDialect)
  show("CREATE TABLE a (b int", sqliteDialect)
  show("", mysqlDialect)
}
