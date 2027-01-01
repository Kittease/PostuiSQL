// The catalog of a real SQLite file. `test/engines/sqlite/native.test.ts` compiles this file and runs
// it again as a native executable.
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { describe, test } from "node:test"
import { errorOf } from "../../../test/helpers/connection.ts"
import { timeLimit } from "../../../test/helpers/speed.ts"
import { newFile, openFile, same, withFile } from "../../../test/helpers/sqlite.ts"
import "../../../test/helpers/whole-runtime.ts"
import type { CatalogSnapshot, Column, Relation, RelationRef } from "../../core/catalog.ts"
import type { Connection } from "../../core/connection.ts"
import { ConnectionError, RefusedError, ServerError } from "../../core/errors.ts"
import { foreignKeysOf } from "../../db/catalog.ts"
import { createCatalogService } from "./catalog.ts"

const catalog = createCatalogService()

function main(name: string): RelationRef {
  return { schema: "main", name }
}

function relationIn({ relations }: CatalogSnapshot, { schema, name }: RelationRef): Relation {
  const relation = relations.find((one) => one.schema === schema && one.name === name)
  assert.ok(relation !== undefined, `the catalog has no ${schema}.${name}`)
  return relation
}

async function read(connection: Connection, name: string): Promise<Relation> {
  return relationIn(await catalog.refresh(connection), main(name))
}

/** A column in one line: what it is, without its numbers. */
function described({
  name,
  typeName,
  nullable,
  defaultValue,
  identity,
  generated,
}: Column): string {
  return [
    `${name}:${typeName}`,
    ...(nullable ? [] : ["not null"]),
    ...(defaultValue === null ? [] : [`default ${defaultValue}`]),
    ...(identity === null ? [] : [identity]),
    ...(generated ? ["generated"] : []),
  ].join(" ")
}

function columnsOf({ columns }: Relation): readonly string[] {
  return columns.map(described)
}

function namesOf({ relations }: CatalogSnapshot): readonly string[] {
  return relations.map(({ schema, name, kind }) => `${schema}.${name} ${kind}`)
}

describe("the tables", () => {
  test("have their columns, and the numbers that the results give", async () => {
    const setup = `
      CREATE TABLE "My Orders" (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        label varchar(20) NOT NULL DEFAULT 'it''s' UNIQUE,
        "a ""b""",
        twice AS (id * 2),
        kept INT GENERATED ALWAYS AS (id + 1) STORED NOT NULL,
        made TEXT DEFAULT CURRENT_TIMESTAMP
      );
      CREATE VIEW v AS SELECT id, label, id + 1 AS next FROM "My Orders"`
    await withFile(setup, async (connection, file) => {
      const snapshot = await catalog.snapshot(connection)
      assert.equal(snapshot.database, file)
      same(namesOf(snapshot), ["main.My Orders table", "main.v view"])
      same(
        [snapshot.schemas, snapshot.searchPath, snapshot.enums],
        [[{ name: "main", system: false }], ["main"], []],
      )
      const orders = relationIn(snapshot, main("My Orders"))
      same(columnsOf(orders), [
        "id:INTEGER not null by-default",
        "label:varchar(20) not null default 'it''s'",
        'a "b":',
        "twice: generated",
        "kept:INT not null generated",
        "made:TEXT default CURRENT_TIMESTAMP",
      ])
      same(orders.primaryKey, { name: "primary key", columns: ["id"] })
      same(orders.uniqueKeys, [{ name: "sqlite_autoindex_My Orders_1", columns: ["label"] }])
      same(orders.rowSecurity, { enabled: false, forced: false, policies: [] })

      const { fields } = await connection.execute('SELECT * FROM "my orders"', [])
      same(
        fields.map(({ tableOid, columnNumber }) => [tableOid, columnNumber]),
        orders.columns.map(({ number }) => [orders.oid, number]),
      )
      same(columnsOf(relationIn(snapshot, main("v"))), ["id:INTEGER", "label:varchar(20)", "next:"])
    })
  })

  test("can have a key of several columns, in its own order", async () => {
    const setup = `
      CREATE TABLE lines (a INT, b TEXT, c, CONSTRAINT lines_key PRIMARY KEY (b, a),
        CONSTRAINT lines_pair UNIQUE (C, a));
      CREATE TABLE plain (a INTEGER, b INTEGER, PRIMARY KEY (b, a))`
    await withFile(setup, async (connection) => {
      const lines = await read(connection, "lines")
      // SQLite accepts NULL in such a key.
      same(columnsOf(lines), ["a:INT", "b:TEXT", "c:"])
      same(lines.primaryKey, { name: "lines_key", columns: ["b", "a"] })
      same(lines.uniqueKeys, [{ name: "lines_pair", columns: ["c", "a"] }])
      const plain = await read(connection, "plain")
      same(plain.primaryKey, { name: "sqlite_autoindex_plain_1", columns: ["b", "a"] })
    })
  })

  test("without a key have the number of their rows, when a result can give it", async () => {
    const setup = `
      CREATE TABLE plain (a, b);
      CREATE TABLE keyed (id INTEGER PRIMARY KEY);
      CREATE TABLE named (a TEXT PRIMARY KEY);
      CREATE TABLE odd (a, ROWID TEXT);
      CREATE TABLE words (word TEXT PRIMARY KEY) WITHOUT ROWID;
      CREATE VIRTUAL TABLE found USING fts5(body);
      CREATE VIEW v AS SELECT * FROM plain`
    await withFile(setup, async (connection) => {
      const { relations } = await catalog.snapshot(connection)
      same(
        relations.map(({ name, rowNumber = null }) => [name, rowNumber?.name ?? null]),
        [
          ["found", null],
          ["keyed", null],
          ["named", null],
          ["odd", null],
          ["plain", "rowid"],
          ["v", null],
          ["words", null],
        ],
      )
      const plain = relations.find(({ name }) => name === "plain")
      const { fields } = await connection.execute("SELECT rowid, * FROM plain", [])
      same(
        fields.map(({ tableOid, columnNumber }) => [tableOid, columnNumber]),
        [
          [plain?.oid, plain?.rowNumber?.number],
          ...(plain?.columns ?? []).map(({ number }) => [plain?.oid, number]),
        ],
      )
    })
  })

  test("without rowid and strict ones say what they refuse", async () => {
    const setup = `
      CREATE TABLE words (word TEXT, size INTEGER, PRIMARY KEY (word, size DESC)) WITHOUT ROWID;
      CREATE TABLE numbered (id INTEGER PRIMARY KEY, v) WITHOUT ROWID;
      CREATE TABLE strict_ones (id INT PRIMARY KEY, any_value ANY, n INTEGER NOT NULL) STRICT;
      CREATE TABLE strict_row (id INTEGER PRIMARY KEY, t TEXT) STRICT`
    await withFile(setup, async (connection) => {
      const words = await read(connection, "words")
      same(columnsOf(words), ["word:TEXT not null", "size:INTEGER not null"])
      same(words.primaryKey, { name: "sqlite_autoindex_words_1", columns: ["word", "size"] })
      // Nothing numbers the rows of such a table.
      same(columnsOf(await read(connection, "numbered")), ["id:INTEGER not null", "v:"])
      same(columnsOf(await read(connection, "strict_ones")), [
        "id:INT not null",
        "any_value:ANY",
        "n:INTEGER not null",
      ])
      same(columnsOf(await read(connection, "strict_row")), [
        "id:INTEGER not null by-default",
        "t:TEXT",
      ])
      same((await catalog.detail(connection, main("words"))).indexes, [
        {
          name: "sqlite_autoindex_words_1",
          unique: true,
          primary: true,
          method: "btree",
          keys: ["word", "size DESC"],
          definition: "PRIMARY KEY (word, size DESC)",
          condition: null,
        },
      ])
    })
  })

  test("only number their rows when the key is the number of the row", async () => {
    const setup = `
      CREATE TABLE a (id INT PRIMARY KEY);
      CREATE TABLE b (id INTEGER PRIMARY KEY DESC);
      CREATE TABLE c (id INTEGER, PRIMARY KEY (id));
      CREATE TABLE d (id INTEGER)`
    await withFile(setup, async (connection) => {
      const found: string[] = []
      for (const name of ["a", "b", "c", "d"]) {
        const relation = await read(connection, name)
        found.push(`${columnsOf(relation).join()} ${relation.primaryKey?.name ?? "no key"}`)
        // What the catalog says is what SQLite does.
        await connection.query(`INSERT INTO ${name} VALUES (NULL)`)
        const { rows } = await connection.execute(`SELECT id FROM ${name}`, [])
        assert.equal(rows[0]?.[0] === null, relation.columns[0]?.identity === null, name)
      }
      same(found, [
        "id:INT sqlite_autoindex_a_1",
        "id:INTEGER sqlite_autoindex_b_1",
        "id:INTEGER not null by-default primary key",
        "id:INTEGER no key",
      ])
    })
  })

  test("that are virtual have the columns of SELECT *, and hide what they store", async () => {
    const setup = `
      CREATE VIRTUAL TABLE boxes USING rtree(id, x0, x1);
      CREATE VIRTUAL TABLE notes USING fts5(title, body);
      INSERT INTO notes VALUES ('a', 'b')`
    await withFile(setup, async (connection) => {
      const snapshot = await catalog.snapshot(connection)
      same(namesOf(snapshot), ["main.boxes table", "main.notes table"])
      same(columnsOf(relationIn(snapshot, main("boxes"))), ["id:INT", "x0:REAL", "x1:REAL"])
      const notes = relationIn(snapshot, main("notes"))
      same(columnsOf(notes), ["title:", "body:"])
      assert.equal(notes.primaryKey, null)
      const { fields } = await connection.execute("SELECT * FROM notes", [])
      same(
        fields.map(({ tableOid, columnNumber }) => [tableOid, columnNumber]),
        notes.columns.map(({ number }) => [notes.oid, number]),
      )
      same(await catalog.detail(connection, main("notes")), {
        indexes: [],
        checks: [],
        triggers: [],
      })
      assert.equal(
        await catalog.ddl(connection, main("notes")),
        "CREATE VIRTUAL TABLE notes USING fts5(title, body);\n",
      )
    })
  })

  test("have a count of rows once the file is analyzed", async () => {
    const setup = `
      CREATE TABLE some (a, b); CREATE INDEX few ON some (a) WHERE a > 98; CREATE INDEX every ON some (b);
      CREATE TABLE bare (a); CREATE TABLE later (a);
      INSERT INTO some WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n LIMIT 100) SELECT i, i FROM n;
      INSERT INTO bare VALUES (1), (2)`
    await withFile(setup, async (connection) => {
      const counts = async () =>
        (await catalog.refresh(connection)).relations.map(
          ({ name, estimatedRows }) => `${name} ${estimatedRows}`,
        )
      same(await counts(), ["bare null", "later null", "some null"])
      await connection.query("ANALYZE")
      // `sqlite_stat1` itself is not listed.
      same(await counts(), ["bare 2", "later null", "some 100"])
    })
  })
})

describe("what SQLite no longer understands", () => {
  test("is listed without its columns, and hides nothing else", async () => {
    const setup = `
      CREATE TABLE gone (a); CREATE TABLE kept (a TEXT);
      CREATE VIEW broken AS SELECT * FROM gone; CREATE VIEW fine AS SELECT a AS b FROM kept;
      DROP TABLE gone`
    await withFile(setup, async (connection) => {
      await connection.query("BEGIN")
      const snapshot = await catalog.snapshot(connection)
      same(
        snapshot.relations.map((relation) => [relation.name, ...columnsOf(relation)]),
        [["broken"], ["fine", "b:TEXT"], ["kept", "a:TEXT"]],
      )
      assert.equal(
        await catalog.ddl(connection, main("broken")),
        "CREATE VIEW broken AS SELECT * FROM gone;\n",
      )
      // The transaction of the user goes on.
      assert.equal(connection.transactionState, "in-transaction")
      await connection.query("COMMIT")
    })
  })
})

describe("a virtual table whose module is missing", () => {
  test("is listed without its columns", async () => {
    const setup = `
      CREATE TABLE kept (a TEXT); CREATE VIEW fine AS SELECT a FROM kept;
      CREATE VIRTUAL TABLE boxes USING rtree(id, x0, x1)`
    await withFile(setup, async (_, file) => {
      // As a file made by a program that has a module of its own.
      const other = join(dirname(file), "module.db")
      const bytes = readFileSync(file)
      bytes.write("xtree", bytes.indexOf("rtree(id, x0, x1)"))
      writeFileSync(other, bytes)
      const connection = await openFile(other)
      try {
        const snapshot = await catalog.snapshot(connection)
        same(columnsOf(relationIn(snapshot, main("boxes"))), [])
        same(columnsOf(relationIn(snapshot, main("fine"))), ["a:TEXT"])
        assert.equal(
          await catalog.ddl(connection, main("boxes")),
          "CREATE VIRTUAL TABLE boxes USING xtree(id, x0, x1);\n",
        )
        same((await catalog.detail(connection, main("boxes"))).indexes, [])
      } finally {
        await connection.close()
      }
    })
  })
})

describe("the foreign keys", () => {
  test("say where they point, with the names of the other table", async () => {
    const setup = `
      CREATE TABLE People (Id INTEGER PRIMARY KEY, boss REFERENCES people);
      CREATE TABLE pairs (x, y, PRIMARY KEY (y, x));
      CREATE TABLE links (
        a INT CONSTRAINT "to people" REFERENCES PEOPLE (ID) ON DELETE CASCADE ON UPDATE SET NULL,
        b INT, c INT,
        CONSTRAINT twice FOREIGN KEY (b, c) REFERENCES pairs ON DELETE RESTRICT,
        CONSTRAINT twice FOREIGN KEY (c, b) REFERENCES pairs (x, y) ON UPDATE SET DEFAULT
      )`
    await withFile(setup, async (connection) => {
      const snapshot = await catalog.snapshot(connection)
      const { outgoing, incoming } = foreignKeysOf(snapshot, main("links"))
      same(outgoing, [
        {
          name: "to people",
          from: main("links"),
          columns: ["a"],
          to: main("People"),
          referencedColumns: ["Id"],
          onUpdate: "set-null",
          onDelete: "cascade",
        },
        {
          name: "twice",
          from: main("links"),
          columns: ["b", "c"],
          to: main("pairs"),
          referencedColumns: ["y", "x"],
          onUpdate: "no-action",
          onDelete: "restrict",
        },
        {
          // Two rows of the Structure tab must not have the same name.
          name: "foreign key 0",
          from: main("links"),
          columns: ["c", "b"],
          to: main("pairs"),
          referencedColumns: ["x", "y"],
          onUpdate: "set-default",
          onDelete: "no-action",
        },
      ])
      same(incoming, [])
      const own = foreignKeysOf(snapshot, main("People"))
      same(
        [...own.outgoing, ...own.incoming].map(({ name, from }) => `${from.name} ${name}`),
        ["People foreign key 0", "People foreign key 0", "links to people"],
      )
    })
  })

  test("can point to nothing, which SQLite accepts", async () => {
    const setup = `
      CREATE TABLE pairs (x, y, PRIMARY KEY (x, y));
      CREATE TABLE links (a REFERENCES missing, b REFERENCES missing (id), c REFERENCES pairs)`
    await withFile(setup, async (connection) => {
      const { foreignKeys } = await catalog.snapshot(connection)
      same(
        foreignKeys.map(({ columns, to, referencedColumns }) => [columns, to, referencedColumns]),
        [
          [["a"], main("missing"), []],
          [["b"], main("missing"), ["id"]],
          [["c"], main("pairs"), []],
        ],
      )
    })
  })
})

describe("the detail of a table", () => {
  const setup = `
    CREATE TABLE t (id INTEGER PRIMARY KEY, n TEXT COLLATE NOCASE UNIQUE, v INT CHECK (v > 0),
      CONSTRAINT "short name" CHECK (length(n) < 9));
    CREATE UNIQUE INDEX by_value ON t (v DESC, lower(n)) WHERE v IS NOT NULL;
    CREATE TRIGGER after_insert AFTER INSERT ON t BEGIN UPDATE t SET v = 1 WHERE v IS NULL; END;
    CREATE VIEW seen AS SELECT n FROM t -- only the names
    ;
    CREATE TRIGGER add_seen INSTEAD OF INSERT ON seen BEGIN INSERT INTO t (n) VALUES (new.n); END`

  test("has its indexes, its checks and its triggers", async () => {
    await withFile(setup, async (connection) => {
      const byValue = "CREATE UNIQUE INDEX by_value ON t (v DESC, lower(n)) WHERE v IS NOT NULL"
      same(await catalog.detail(connection, main("t")), {
        indexes: [
          {
            name: "by_value",
            unique: true,
            primary: false,
            method: "btree",
            keys: ["v DESC", "lower(n)"],
            definition: byValue,
            condition: "v IS NOT NULL",
          },
          {
            name: "sqlite_autoindex_t_1",
            unique: true,
            primary: false,
            method: "btree",
            keys: ["n COLLATE NOCASE"],
            definition: "UNIQUE (n COLLATE NOCASE)",
            condition: null,
          },
        ],
        checks: [
          { name: "v > 0", definition: "CHECK (v > 0)" },
          { name: "short name", definition: "CHECK (length(n) < 9)" },
        ],
        triggers: [
          {
            name: "after_insert",
            enabled: true,
            definition:
              "CREATE TRIGGER after_insert AFTER INSERT ON t BEGIN UPDATE t SET v = 1 WHERE v IS NULL; END",
          },
        ],
      })
      // A check has the name that SQLite gives in its error.
      const error = await errorOf(connection.query("INSERT INTO t (v) VALUES (-1)"))
      assert.ok(error instanceof ServerError)
      assert.equal(error.constraint, "v > 0")
      const seen = await catalog.detail(connection, main("seen"))
      same([seen.indexes.length, seen.checks.length, seen.triggers.length], [0, 0, 1])
    })
  })

  test("shows the statements of sqlite_schema, which make the same table again", async () => {
    await withFile(setup, async (connection, file) => {
      const table = await catalog.ddl(connection, main("t"))
      assert.equal(
        table,
        `CREATE TABLE t (id INTEGER PRIMARY KEY, n TEXT COLLATE NOCASE UNIQUE, v INT CHECK (v > 0),
      CONSTRAINT "short name" CHECK (length(n) < 9));

CREATE UNIQUE INDEX by_value ON t (v DESC, lower(n)) WHERE v IS NOT NULL;

CREATE TRIGGER after_insert AFTER INSERT ON t BEGIN UPDATE t SET v = 1 WHERE v IS NULL; END;
`,
      )
      const view = await catalog.ddl(connection, main("seen"))
      const schemaSql = "SELECT type, name, tbl_name, sql FROM sqlite_schema"
      const copy = await openFile(newFile(join(dirname(file)), "copy.db"))
      try {
        await copy.query(table)
        await copy.query(view)
        const expected = await connection.execute(schemaSql, [])
        same((await copy.execute(schemaSql, [])).rows, expected.rows)
      } finally {
        await copy.close()
      }
    })
  })

  test("is found whatever the case of the name, and refused when there is none", async () => {
    await withFile(setup, async (connection) => {
      const other = { schema: "MAIN", name: "T" }
      assert.equal((await catalog.detail(connection, other)).checks.length, 2)
      for (const missing of [main("nothing"), { schema: "other", name: "t" }]) {
        for (const reading of [
          catalog.detail(connection, missing),
          catalog.ddl(connection, missing),
        ]) {
          const error = await errorOf(reading)
          assert.ok(error instanceof ServerError, String(error))
          assert.equal(error.message, `no such table: ${missing.schema}.${missing.name}`)
        }
      }
    })
  })
})

describe("the schemas", () => {
  test("are the file, the temporary tables and the attached files", async () => {
    await withFile("CREATE TABLE t (a)", async (connection, file) => {
      const other = newFile(dirname(file), "other.db")
      await connection.execute('ATTACH ? AS "my other"', [other])
      await connection.query(`
        CREATE TABLE "my other".t (b INT PRIMARY KEY, c REFERENCES t CONSTRAINT one CHECK (c > 1));
        CREATE INDEX "my other".by_c ON t (c);
        CREATE TABLE "my other".only_there (a)`)
      // To look for temporary triggers must not create the schema.
      await catalog.detail(connection, main("t"))
      same((await catalog.snapshot(connection)).searchPath, ["main", "my other"])
      await connection.query(`
        CREATE TEMP TABLE t (z);
        CREATE TEMP TRIGGER on_main AFTER INSERT ON main.t BEGIN SELECT 1; END;
        CREATE TEMP TRIGGER on_temp AFTER INSERT ON t BEGIN SELECT 1; END;
        CREATE TEMP TRIGGER on_other AFTER INSERT ON only_there BEGIN SELECT 1; END`)

      const snapshot = await catalog.refresh(connection)
      same(
        snapshot.schemas.map(({ name }) => name),
        ["main", "temp", "my other"],
      )
      same(snapshot.searchPath, ["temp", "main", "my other"])
      same(namesOf(snapshot), [
        "main.t table",
        "my other.only_there table",
        "my other.t table",
        "temp.t table",
      ])
      const attached: RelationRef = { schema: "my other", name: "t" }
      const relation = relationIn(snapshot, attached)
      same(columnsOf(relation), ["b:INT", "c:"])
      // A foreign key stays in its file.
      same(
        snapshot.foreignKeys.map(({ from, to, referencedColumns }) => [
          from,
          to,
          referencedColumns,
        ]),
        [[attached, attached, ["b"]]],
      )
      const { fields } = await connection.execute('SELECT c FROM "my other".t', [])
      same(
        [fields[0]?.tableOid, fields[0]?.columnNumber],
        [relation.oid, relation.columns[1]?.number],
      )
      assert.equal(new Set(snapshot.relations.map(({ oid }) => oid)).size, 4)

      const triggersOf = async (schema: string, name: string) =>
        (await catalog.detail(connection, { schema, name })).triggers.map((one) => one.name)
      same(
        [
          await triggersOf("main", "t"),
          await triggersOf("temp", "t"),
          await triggersOf("my other", "t"),
          await triggersOf("my other", "only_there"),
        ],
        [["on_main"], ["on_temp"], [], ["on_other"]],
      )
      const { checks, indexes } = await catalog.detail(connection, attached)
      same(checks, [{ name: "one", definition: "CHECK (c > 1)" }])
      same(
        indexes.map(({ name }) => name),
        ["sqlite_autoindex_t_1", "by_c"],
      )
      assert.equal(
        await catalog.ddl(connection, attached),
        "CREATE TABLE t (b INT PRIMARY KEY, c REFERENCES t CONSTRAINT one CHECK (c > 1));\n\nCREATE INDEX by_c ON t (c);\n",
      )
      // It belongs to this session, not to the table.
      assert.equal(await catalog.ddl(connection, main("t")), "CREATE TABLE t (a);\n")
      assert.equal(
        await catalog.ddl(connection, { schema: "temp", name: "t" }),
        "CREATE TABLE t (z);\n\nCREATE TRIGGER on_temp AFTER INSERT ON t BEGIN SELECT 1; END;\n",
      )
    })
  })
})

describe("the service", () => {
  test("keeps what it read until it is asked again", async () => {
    await withFile("CREATE TABLE t (a)", async (connection) => {
      const first = await catalog.snapshot(connection)
      await connection.query("CREATE TABLE u (a)")
      assert.equal((await catalog.snapshot(connection)).relations.length, 1)
      const second = await catalog.refresh(connection)
      same(namesOf(second), ["main.t table", "main.u table"])
      assert.equal(relationIn(second, main("t")).oid, relationIn(first, main("t")).oid)
    })
  })

  test("reads an empty file, and one that is read-only", async () => {
    await withFile("SELECT 1", async (connection) => {
      const { relations, foreignKeys } = await catalog.snapshot(connection)
      same([relations, foreignKeys], [[], []])
    })
    await withFile("CREATE TABLE t (a PRIMARY KEY)", async (_, file) => {
      const reader = await openFile(file, true)
      try {
        same(namesOf(await catalog.snapshot(reader)), ["main.t table"])
        assert.equal((await catalog.detail(reader, main("t"))).indexes.length, 1)
      } finally {
        await reader.close()
      }
    })
  })

  test("has no list of databases, and nothing once the file is closed", async () => {
    await withFile("CREATE TABLE t (a)", async (connection) => {
      assert.ok((await errorOf(catalog.databases(connection))) instanceof RefusedError)
      await catalog.snapshot(connection)
      await connection.close()
      assert.ok((await errorOf(catalog.snapshot(connection))) instanceof ConnectionError)
    })
  })

  test("reads a thousand tables while nobody waits", async (t) => {
    const tables = Array.from(
      { length: 1000 },
      (_, index) =>
        `CREATE TABLE t${index} (id INTEGER PRIMARY KEY, a TEXT UNIQUE, b INT, c, d, e, f, g,
          CONSTRAINT up${index} FOREIGN KEY (b) REFERENCES t${index} (id))`,
    )
    await withFile(`BEGIN; ${tables.join(";")}; COMMIT`, async (connection) => {
      const start = performance.now()
      const { relations, foreignKeys } = await catalog.snapshot(connection)
      const time = performance.now() - start
      same([relations.length, foreignKeys.length], [1000, 1000])
      t.diagnostic(`1,000 tables in ${Math.round(time)} ms`)
      assert.ok(time < timeLimit(1000), `${time} ms`)
    })
  })
})
