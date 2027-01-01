// The parts of a `CREATE TABLE` in the dialects of the engines that change a table from its statement.
// `test/engines` asks their servers for the statements of the seed, and gives them the changes.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { unchangedTexts } from "../../test/helpers/table-statements.ts"
import type { Dialect } from "../core/index.ts"
import { mariadbDialect } from "../engines/mariadb/dialect.ts"
import { mysqlDialect } from "../engines/mysql/dialect.ts"
import { postgresqlDialect } from "../engines/postgresql/dialect.ts"
import { sqliteDialect } from "../engines/sqlite/dialect.ts"
import { splitStatements } from "./statements.ts"
import {
  addColumn,
  addConstraint,
  type ColumnReplacement,
  columnWith,
  type Place,
  readTableStatement,
  removeColumn,
  removeConstraint,
  replaceColumn,
  type TableStatement,
} from "./table-statement.ts"

const root = fileURLToPath(new URL("../..", import.meta.url))

const nothing: ColumnReplacement = {
  name: null,
  type: null,
  nullable: null,
  default: null,
  dropsTextOptions: false,
}

function tableOf(sql: string, dialect: Dialect): TableStatement {
  const table = readTableStatement(sql, dialect)
  assert.ok(table !== null, sql)
  return table
}

function columnOf(table: TableStatement, name: string) {
  const column = table.columns.find((one) => one.name === name)
  assert.ok(column !== undefined, name)
  return column
}

/** The statement after a change of one column. */
function changed(
  sql: string,
  name: string,
  replacement: Partial<ColumnReplacement>,
  dialect: Dialect = sqliteDialect,
): string {
  const table = tableOf(sql, dialect)
  return replaceColumn(table, columnOf(table, name), { ...nothing, ...replacement })
}

/** A table of one column after a change, without what is around the column. */
function definition(
  column: string,
  replacement: Partial<ColumnReplacement>,
  dialect: Dialect = mysqlDialect,
): string {
  const table = tableOf(`CREATE TABLE t (${column})`, dialect)
  const [first] = table.columns
  assert.ok(first !== undefined)
  return columnWith(table, first, { ...nothing, ...replacement })
}

/** What is read of each column: its name, type, text options, NULL and default. */
function columnsOf(sql: string, dialect: Dialect): string[] {
  const { columns } = tableOf(sql, dialect)
  const text = (place: Place | null) =>
    place === null ? "-" : sql.slice(place.start, place.end).replace(/\s+/g, " ")
  return columns.map(
    ({ name, type, textOptions, nullability, defaultValue }) =>
      `${name}: ${text(type)} | ${textOptions.map(text).join(" ") || "-"} | ${text(nullability)} | ${text(defaultValue)}`,
  )
}

/** What is read of each constraint, and its text. */
function constraintsOf(sql: string, dialect: Dialect): string[] {
  return tableOf(sql, dialect).constraints.map(
    ({ kind, name, column, columns, start, end }) =>
      `${kind} ${name ?? "-"} in ${column ?? "-"} (${columns.join(", ")}): ${sql.slice(start, end).replace(/\s+/g, " ")}`,
  )
}

const shown = `CREATE TABLE \`odd\` (
  \`id\` int NOT NULL AUTO_INCREMENT COMMENT 'n',
  \`a,(b\` varchar(20) CHARACTER SET latin1 COLLATE latin1_bin NOT NULL DEFAULT 'a,(b' COMMENT 'it''s, (a) \\' "b"',
  \`at\` timestamp(3) NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3) COMMENT 'x',
  \`c\` int GENERATED ALWAYS AS ((length(\`a,(b\`) + 1)) STORED COMMENT 'gen',
  \`d\` int DEFAULT ((1 + (2 * 3))) /*!80023 INVISIBLE */,
  \`g\` bigint(20) unsigned zerofill NOT NULL DEFAULT '00000000000000000001',
  \`i\` enum('a,b','(c','d''e') DEFAULT 'a,b',
  \`j\` bit(3) DEFAULT b'101',
  \`m\` int /*!50606 STORAGE DISK */ DEFAULT NULL,
  \`p\` point NOT NULL /*!80003 SRID 4326 */,
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`u\` (\`a,(b\`(10) DESC,\`at\`) COMMENT 'k, (',
  KEY \`fx\` (((\`id\` + 1)),\`g\`),
  SPATIAL KEY \`sp\` (\`p\`),
  CONSTRAINT \`fk\` FOREIGN KEY (\`id\`, \`g\`) REFERENCES \`o\` (\`x\`, \`y\`) ON DELETE SET NULL,
  CONSTRAINT \`ck\` CHECK (((\`g\` > 0) and (\`id\` < 9))) /*!80016 NOT ENFORCED */
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='a, (b'
/*!50100 PARTITION BY HASH (\`id\`)
PARTITIONS 2 */`

const mariadb = `CREATE TABLE \`t\` (
  \`tags\` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT json_array() CHECK (json_valid(\`tags\`)),
  \`z\` varchar(2000) /*M!100301 COMPRESSED*/ CHARACTER SET latin1 COLLATE latin1_bin DEFAULT 'x',
  \`n\` int(11) DEFAULT nextval(\`shop\`.\`numbers\`) COMMENT 'f' CHECK (\`n\` > 0),
  \`h\` double DEFAULT -1.5,
  \`w\` int(11) DEFAULT NULL WITHOUT SYSTEM VERSIONING,
  \`p1\` date NOT NULL,
  \`s\` timestamp(6) GENERATED ALWAYS AS ROW START INVISIBLE,
  PERIOD FOR \`app\` (\`p1\`, \`p2\`),
  UNIQUE KEY \`b\` (\`n\`,\`app\` WITHOUT OVERLAPS),
  VECTOR KEY \`vk\` (\`v\`)
) ENGINE=InnoDB`

const written = `CREATE TABLE "Notes, (1)" ( -- the notes, (all)
  id INTEGER CONSTRAINT pk PRIMARY KEY ASC ON CONFLICT FAIL AUTOINCREMENT, -- the key, (1)
  [a,b] timestamp with time zone NOT NULL ON CONFLICT ABORT DEFAULT CURRENT_TIMESTAMP,
  'c' DEFAULT "x" COLLATE nocase, /* d, ( */ d,
  key text DEFAULT -1 CHECK (key <> ',)' AND /* ) */ key <> ')'),
  -- about e
  e double precision(10, 2) UNIQUE REFERENCES "o" (x) ON DELETE SET NULL ON UPDATE NO ACTION
    MATCH FULL NOT DEFERRABLE INITIALLY DEFERRED NOT NULL,
  f int GENERATED ALWAYS AS (length(key) + 1) VIRTUAL,
  g AS (1),
  CONSTRAINT one UNIQUE (id, [a,b] COLLATE nocase DESC) ON CONFLICT IGNORE
  CHECK (d > ',') CONSTRAINT "two, 2" CHECK (e > 1),
  FOREIGN KEY (d, e) REFERENCES o (x, y) ON DELETE CASCADE
) STRICT, WITHOUT ROWID -- the end`

describe("the parts", () => {
  test("of a statement of MySQL", () => {
    assert.deepEqual(columnsOf(shown, mysqlDialect), [
      "id: int | - | NOT NULL | -",
      "a,(b: varchar(20) | CHARACTER SET latin1 COLLATE latin1_bin | NOT NULL | 'a,(b'",
      "at: timestamp(3) | - | NULL | CURRENT_TIMESTAMP(3)",
      "c: int | - | - | -",
      "d: int | - | - | ((1 + (2 * 3)))",
      "g: bigint(20) unsigned zerofill | - | NOT NULL | '00000000000000000001'",
      "i: enum('a,b','(c','d''e') | - | - | 'a,b'",
      "j: bit(3) | - | - | b'101'",
      "m: int | - | - | NULL",
      "p: point | - | NOT NULL | -",
    ])
    assert.deepEqual(constraintsOf(shown, mysqlDialect), [
      "primary-key - in - (id): PRIMARY KEY (`id`)",
      "unique u in - (a,(b, at): UNIQUE KEY `u` (`a,(b`(10) DESC,`at`) COMMENT 'k, ('",
      "index fx in - (g): KEY `fx` (((`id` + 1)),`g`)",
      "index sp in - (p): SPATIAL KEY `sp` (`p`)",
      "foreign-key fk in - (id, g): FOREIGN KEY (`id`, `g`) REFERENCES `o` (`x`, `y`) ON DELETE SET NULL",
      "check ck in - (): CHECK (((`g` > 0) and (`id` < 9))) /*!80016 NOT ENFORCED */",
    ])
  })

  test("of a statement of MariaDB", () => {
    assert.deepEqual(columnsOf(mariadb, mariadbDialect), [
      "tags: longtext | CHARACTER SET utf8mb4 COLLATE utf8mb4_bin | NOT NULL | json_array()",
      "z: varchar(2000) | /*M!100301 COMPRESSED*/ CHARACTER SET latin1 COLLATE latin1_bin | - | 'x'",
      "n: int(11) | - | - | nextval(`shop`.`numbers`)",
      "h: double | - | - | -1.5",
      "w: int(11) | - | - | NULL",
      "p1: date | - | NOT NULL | -",
      "s: timestamp(6) | - | - | -",
    ])
    assert.deepEqual(constraintsOf(mariadb, mariadbDialect), [
      "check - in tags (): CHECK (json_valid(`tags`))",
      "check - in n (): CHECK (`n` > 0)",
      "other - in - (p1, p2): PERIOD FOR `app` (`p1`, `p2`)",
      "unique b in - (n, app): UNIQUE KEY `b` (`n`,`app` WITHOUT OVERLAPS)",
      "index vk in - (v): VECTOR KEY `vk` (`v`)",
    ])
  })

  test("of a statement that was typed for SQLite", () => {
    assert.deepEqual(columnsOf(written, sqliteDialect), [
      "id: INTEGER | - | - | -",
      "a,b: timestamp with time zone | - | NOT NULL ON CONFLICT ABORT | CURRENT_TIMESTAMP",
      'c: - | COLLATE nocase | - | "x"',
      "d: - | - | - | -",
      "key: text | - | - | -1",
      "e: double precision(10, 2) | - | NOT NULL | -",
      "f: int | - | - | -",
      "g: - | - | - | -",
    ])
    assert.deepEqual(constraintsOf(written, sqliteDialect), [
      "primary-key pk in id (id): PRIMARY KEY ASC ON CONFLICT FAIL AUTOINCREMENT",
      "check - in key (): CHECK (key <> ',)' AND /* ) */ key <> ')')",
      "unique - in e (e): UNIQUE",
      'foreign-key - in e (e): REFERENCES "o" (x) ON DELETE SET NULL ON UPDATE NO ACTION MATCH FULL NOT DEFERRABLE INITIALLY DEFERRED',
      "unique one in - (id, a,b): UNIQUE (id, [a,b] COLLATE nocase DESC) ON CONFLICT IGNORE",
      "check one in - (): CHECK (d > ',')",
      "check two, 2 in - (): CHECK (e > 1)",
      "foreign-key - in - (d, e): FOREIGN KEY (d, e) REFERENCES o (x, y) ON DELETE CASCADE",
    ])
  })

  test("with the name of the table, and its schema", () => {
    for (const [sql, name] of [
      [written, '"Notes, (1)"'],
      ["create temp table if not exists main . [a b](id)", "main . [a b]"],
      ["CREATE TABLE a AS SELECT 1", null],
      ["CREATE TABLE a (id int, b int(3)", null],
      ["CREATE VIRTUAL TABLE a USING fts5(b)", null],
      ["CREATE INDEX a ON b (c)", null],
      ["SELECT 1", null],
      ["", null],
    ] as const) {
      const table = readTableStatement(sql, sqliteDialect)
      assert.equal(table && sql.slice(table.name.start, table.name.end), name, sql)
    }
  })
})

describe("a statement that is read then written is the same", () => {
  test("whatever it has", () => {
    unchangedTexts(shown, mysqlDialect)
    unchangedTexts(mariadb, mariadbDialect)
    unchangedTexts(written, sqliteDialect)
    unchangedTexts(written.replaceAll("\n", "\r\n"), sqliteDialect)
    unchangedTexts('CREATE TABLE t("a"text DEFAULT(1)CHECK(a>1),b int(3)NOT NULL)', sqliteDialect)
  })

  for (const [name, file, dialect, count] of [
    ["SQLite", "sqlite/02-schema.sql", sqliteDialect, 11],
    ["MySQL", "mysql/02-schema.sql", mysqlDialect, 10],
    ["MariaDB", "mysql/02-schema.sql", mariadbDialect, 10],
    ["MariaDB alone", "mysql/04-objects.mariadb.sql", mariadbDialect, 1],
  ] as const) {
    test(`for the seed of ${name}, as it is typed`, () => {
      const sql = readFileSync(join(root, "seed", file), "utf8")
      const tables = splitStatements(sql, dialect)
        .map(({ text }) => text)
        .filter((text) => readTableStatement(text, dialect) !== null)
      assert.equal(tables.length, count)
      for (const text of tables) {
        unchangedTexts(text, dialect)
      }
    })
  }
})

describe("a change of a column", () => {
  const edits: Partial<ColumnReplacement> = {
    name: "renamed",
    type: "blob",
    nullable: false,
    default: { expression: "'new, ('" },
  }

  for (const [name, sql, dialect] of [
    ["MySQL", shown, mysqlDialect],
    ["MariaDB", mariadb, mariadbDialect],
    ["SQLite", written, sqliteDialect],
  ] as const) {
    test(`leaves the bytes of all the others, in ${name}`, () => {
      const table = tableOf(sql, dialect)
      for (const column of table.columns) {
        const text = replaceColumn(table, column, { ...nothing, ...edits })
        const before = sql.slice(0, column.start)
        const after = sql.slice(column.end)
        assert.ok(text.startsWith(before) && text.endsWith(after), text)
        assert.equal(
          text.slice(before.length, text.length - after.length),
          columnWith(table, column, { ...nothing, ...edits }),
        )
        const again = columnOf(tableOf(text, dialect), "renamed")
        assert.equal(text.slice(again.type?.start, again.type?.end), "blob")
        assert.equal(again.nullable, false)
        assert.equal(
          text.slice(again.defaultValue?.start, again.defaultValue?.end),
          "'new, ('",
          text,
        )
      }
    })
  }

  test("keeps its comment, its collation, `ON UPDATE` and its constraints", () => {
    const at = "at timestamp NOT NULL DEFAULT now() ON UPDATE now() COMMENT 'a, b'"
    assert.equal(
      definition(at, { type: "datetime(3)", nullable: true, default: { expression: null } }),
      "at datetime(3) NULL ON UPDATE now() COMMENT 'a, b'",
    )
    const email =
      "email varchar(9) CHARACTER SET latin1 COLLATE latin1_bin DEFAULT NULL COMMENT 'a' CHECK (email <> '')"
    assert.equal(
      definition(
        email,
        { type: "text", nullable: false, default: { expression: "('a')" } },
        mariadbDialect,
      ),
      "email text CHARACTER SET latin1 COLLATE latin1_bin NOT NULL DEFAULT ('a') COMMENT 'a' CHECK (email <> '')",
    )
    assert.equal(
      definition(
        "a text COLLATE nocase CONSTRAINT u UNIQUE REFERENCES b (c) ON DELETE CASCADE",
        { type: "integer", nullable: false, default: { expression: "1" } },
        sqliteDialect,
      ),
      "a integer COLLATE nocase NOT NULL DEFAULT 1 CONSTRAINT u UNIQUE REFERENCES b (c) ON DELETE CASCADE",
    )
  })

  test("drops what only a text has when it is asked", () => {
    const edits = { type: "int", dropsTextOptions: true }
    for (const [before, after] of [
      ["a text CHARACTER SET b COLLATE c NOT NULL COMMENT 'd'", "a int NOT NULL COMMENT 'd'"],
      ["a varchar(9) /*M!100301 COMPRESSED*/ COLLATE c DEFAULT 'd'", "a int DEFAULT 'd'"],
      ["a int /*!80023 INVISIBLE */", "a int /*!80023 INVISIBLE */"],
    ] as const) {
      assert.equal(definition(before, edits, mariadbDialect), after)
    }
  })

  test("adds NOT NULL and a default where every server takes them", () => {
    const edits = { nullable: false, default: { expression: "1" } }
    for (const [before, after] of [
      ["a int COMMENT 'b'", "a int NOT NULL DEFAULT 1 COMMENT 'b'"],
      ["a int CHECK (a > 0)", "a int NOT NULL DEFAULT 1 CHECK (a > 0)"],
      ["a int /*!80023 INVISIBLE */", "a int NOT NULL DEFAULT 1 /*!80023 INVISIBLE */"],
      ["a varchar(9) CHARACTER SET b", "a varchar(9) CHARACTER SET b NOT NULL DEFAULT 1"],
    ] as const) {
      assert.equal(definition(before, edits), after)
    }
    assert.equal(
      definition("a int GENERATED ALWAYS AS (1) STORED COMMENT 'b'", { nullable: false }),
      "a int GENERATED ALWAYS AS (1) STORED NOT NULL COMMENT 'b'",
    )
  })

  test("removes DEFAULT NULL with NOT NULL, but no other default", () => {
    const edits = { nullable: false }
    assert.equal(definition("a timestamp NULL DEFAULT NULL", edits), "a timestamp NOT NULL")
    assert.equal(definition("a int DEFAULT NULL COMMENT 'b'", edits), "a int NOT NULL COMMENT 'b'")
    assert.equal(definition("a int DEFAULT '1'", edits), "a int NOT NULL DEFAULT '1'")
  })

  test("leaves NULL as it is written when it does not change", () => {
    for (const sql of ["a int", "a int NULL", "a int not  null"]) {
      const nullable = !sql.endsWith("not  null")
      assert.equal(definition(sql, { nullable }), sql)
    }
  })

  test("puts a space where two words would touch", () => {
    const edits = { name: "b", type: "text", default: { expression: "2" } }
    assert.equal(
      definition('"a"int DEFAULT(1)CHECK(a)', edits, sqliteDialect),
      "b text DEFAULT 2 CHECK(a)",
    )
    assert.equal(
      definition("a int(3)CHECK(a)", { nullable: false }, sqliteDialect),
      "a int(3) NOT NULL CHECK(a)",
    )
    assert.equal(
      definition("a DEFAULT(1)CHECK(a)", { default: { expression: null } }, sqliteDialect),
      "a CHECK(a)",
    )
  })

  test("gives a type to a column that has none", () => {
    const edits = { type: "text", nullable: false, default: { expression: "1" } }
    assert.equal(definition("a", edits, sqliteDialect), "a text NOT NULL DEFAULT 1")
    assert.equal(
      changed("CREATE TABLE t (a, b)", "b", edits),
      "CREATE TABLE t (a, b text NOT NULL DEFAULT 1)",
    )
  })

  test("takes a default with the name that SQLite lets it have", () => {
    const edits = { default: { expression: null } }
    assert.equal(
      definition("a int CONSTRAINT b DEFAULT 1 NOT NULL", edits, sqliteDialect),
      "a int NOT NULL",
    )
    assert.equal(
      definition("a int CONSTRAINT b DEFAULT 1 CHECK (a)", edits, sqliteDialect),
      "a int CONSTRAINT b CHECK (a)",
    )
    assert.equal(
      definition("a int -- b\n  DEFAULT 1 -- c\n  CHECK (a)", edits, sqliteDialect),
      "a int -- b\n   -- c\n  CHECK (a)",
    )
  })
})

/** A statement without a column. */
function without(sql: string, name: string): string {
  const table = tableOf(sql, sqliteDialect)
  return removeColumn(table, columnOf(table, name))
}

describe("removing a column", () => {
  for (const [what, sql, name, expected] of [
    ["the first one", "CREATE TABLE t (a int, b int)", "a", "CREATE TABLE t (b int)"],
    [
      "one in the middle",
      "CREATE TABLE t (a int,b int,c int)",
      "b",
      "CREATE TABLE t (a int,c int)",
    ],
    ["the last one", "CREATE TABLE t (a int, b int )", "b", "CREATE TABLE t (a int )"],
    [
      "the last one before a constraint",
      "CREATE TABLE t (a int, b int UNIQUE, CHECK (a))",
      "b",
      "CREATE TABLE t (a int, CHECK (a))",
    ],
    [
      "one with its comment, and not those of the others",
      "CREATE TABLE t (\n  a int, -- a, (\n  b int, -- b\n  -- about c\n  c int -- c\n)",
      "b",
      "CREATE TABLE t (\n  a int, -- a, (\n  -- about c\n  c int -- c\n)",
    ],
    [
      "the last one with its comment",
      "CREATE TABLE t (\n  a int, -- a  \n  b int -- b\n  -- end\n)",
      "b",
      "CREATE TABLE t (\n  a int -- a  \n  -- end\n)",
    ],
    [
      "the last one when a comment would take the parenthesis",
      "CREATE TABLE t (a int, -- a\n  b int)",
      "b",
      "CREATE TABLE t (a int -- a\n  )",
    ],
    [
      "one before a comment about the next one",
      "CREATE TABLE t (a int, /* b */ b int, /* c */ c int)",
      "b",
      "CREATE TABLE t (a int, /* b */ /* c */ c int)",
    ],
    [
      "one between commas that start the lines",
      "CREATE TABLE t (\n    a int\n  , b int -- b\n  -- about c\n  , c int\n)",
      "b",
      "CREATE TABLE t (\n    a int\n  , -- about c\n  c int\n)",
    ],
    [
      "one on lines that end as on Windows",
      "CREATE TABLE t (\r\n  a int, -- a\r\n  b int -- b\r\n)",
      "b",
      "CREATE TABLE t (\r\n  a int -- a\r\n)",
    ],
  ] as const) {
    test(what, () => {
      assert.equal(without(sql, name), expected)
    })
  }
})

describe("removing a constraint", () => {
  for (const [what, sql, index, expected] of [
    [
      "of the table",
      "CREATE TABLE t (\n  a int, -- a\n  CONSTRAINT b CHECK (a), -- b\n  UNIQUE (a)\n)",
      0,
      "CREATE TABLE t (\n  a int, -- a\n  UNIQUE (a)\n)",
    ],
    [
      "at the end of the table",
      "CREATE TABLE t (\n  a int, -- a\n  CONSTRAINT b CHECK (a)\n)",
      0,
      "CREATE TABLE t (\n  a int -- a\n)",
    ],
    [
      "of a column, with its name",
      "CREATE TABLE t (a int CONSTRAINT b CHECK (a) NOT NULL, c int)",
      0,
      "CREATE TABLE t (a int NOT NULL, c int)",
    ],
    [
      "of a column, with all its words",
      "CREATE TABLE t (a int REFERENCES b (c) ON DELETE SET NULL NOT NULL)",
      0,
      "CREATE TABLE t (a int NOT NULL)",
    ],
    [
      "that shares its name",
      "CREATE TABLE t (a int CONSTRAINT b UNIQUE CHECK (a))",
      0,
      "CREATE TABLE t (a int CONSTRAINT b CHECK (a))",
    ],
    [
      "that has no comma before it",
      "CREATE TABLE t (a int, UNIQUE (a) CONSTRAINT b CHECK (a))",
      1,
      "CREATE TABLE t (a int, UNIQUE (a))",
    ],
    [
      "that has no comma after it",
      "CREATE TABLE t (a int, UNIQUE (a) CONSTRAINT b CHECK (a))",
      0,
      "CREATE TABLE t (a int, CONSTRAINT b CHECK (a))",
    ],
  ] as const) {
    test(what, () => {
      const table = tableOf(sql, sqliteDialect)
      const constraint = table.constraints[index]
      assert.ok(constraint !== undefined)
      assert.equal(removeConstraint(table, constraint), expected)
    })
  }
})

describe("adding", () => {
  for (const [what, sql, column, constraint] of [
    [
      "on one line",
      "CREATE TABLE t (a int, UNIQUE (a))",
      "CREATE TABLE t (a int, x int, UNIQUE (a))",
      "CREATE TABLE t (a int, UNIQUE (a), CHECK (a))",
    ],
    [
      "on a line of its own, after the comment of the line before",
      "CREATE TABLE t (\n  a int, -- a, (\n  -- keys\n  CONSTRAINT b UNIQUE (a) -- b\n) STRICT",
      "CREATE TABLE t (\n  a int, -- a, (\n  x int,\n  -- keys\n  CONSTRAINT b UNIQUE (a) -- b\n) STRICT",
      "CREATE TABLE t (\n  a int, -- a, (\n  -- keys\n  CONSTRAINT b UNIQUE (a), -- b\n  CHECK (a)\n) STRICT",
    ],
    [
      "without a constraint yet",
      "CREATE TABLE t (\r\n\ta int -- a\r\n)",
      "CREATE TABLE t (\r\n\ta int, -- a\r\n\tx int\r\n)",
      "CREATE TABLE t (\r\n\ta int, -- a\r\n\tCHECK (a)\r\n)",
    ],
    [
      "before a constraint of the same line",
      "CREATE TABLE t (\n  a int, UNIQUE (a))",
      "CREATE TABLE t (\n  a int,\n  x int, UNIQUE (a))",
      "CREATE TABLE t (\n  a int, UNIQUE (a), CHECK (a))",
    ],
    [
      "between commas that start the lines",
      "CREATE TABLE t (\n    a int -- a\n  , b int -- b\n)",
      "CREATE TABLE t (\n    a int -- a\n  , b int, x int -- b\n)",
      "CREATE TABLE t (\n    a int -- a\n  , b int, CHECK (a) -- b\n)",
    ],
  ] as const) {
    test(what, () => {
      const table = tableOf(sql, sqliteDialect)
      assert.equal(addColumn(table, "x int"), column)
      assert.equal(addConstraint(table, "CHECK (a)"), constraint)
    })
  }

  test("to a statement of a server, before what follows the list", () => {
    const text = addConstraint(tableOf(shown, mysqlDialect), "UNIQUE KEY `n` (`j`)")
    assert.match(text, /NOT ENFORCED \*\/,\n {2}UNIQUE KEY `n` \(`j`\)\n\) ENGINE=InnoDB/)
    assert.match(
      addColumn(tableOf(shown, mysqlDialect), "`n` int"),
      /SRID 4326 \*\/,\n {2}`n` int,\n {2}PRIMARY KEY/,
    )
  })
})

test("PostgreSQL has the same syntax for what is common", () => {
  const sql = "CREATE TABLE a.b (c numeric(10,2) NOT NULL DEFAULT 1, CONSTRAINT d UNIQUE (c))"
  unchangedTexts(sql, postgresqlDialect)
  assert.deepEqual(columnsOf(sql, postgresqlDialect), ["c: numeric(10,2) | - | NOT NULL | 1"])
})
