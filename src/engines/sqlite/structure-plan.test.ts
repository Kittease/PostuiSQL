// The SQL that changes a table of a SQLite file, run on a real file through the service that the app
// calls. It also runs as a native executable: see test/engines/sqlite/native.test.ts.
import assert from "node:assert/strict"
import { dirname, join } from "node:path"
import { describe, test } from "node:test"
import { errorOf, readValue } from "../../../test/helpers/connection.ts"
import { newFile, openFile, same, withFile } from "../../../test/helpers/sqlite.ts"
import "../../../test/helpers/whole-runtime.ts"
import type { ForeignKeyAction, RelationRef } from "../../core/catalog.ts"
import type { Connection } from "../../core/connection.ts"
import { RefusedError } from "../../core/errors.ts"
import type {
  ColumnEdits,
  NewColumn,
  NewConstraint,
  NewIndex,
  NewIndexKey,
  StructureChange,
  StructurePlan,
  TableParts,
} from "../../core/structure.ts"
import { createCatalogService } from "./catalog.ts"
import { createDataService } from "./data.ts"
import { sqliteEngine } from "./sqlite.engine.ts"
import { sqliteStructure as rules } from "./structure.ts"

const catalog = createCatalogService()
const data = createDataService(catalog)

const setup = `
  CREATE TABLE parents (id INTEGER PRIMARY KEY, code TEXT UNIQUE);
  CREATE TABLE kids (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    parent INT CONSTRAINT kids_parent REFERENCES parents (id) ON DELETE CASCADE,
    label TEXT, size INT, twice INT AS (size * 2), note TEXT
  );
  CREATE INDEX kids_label ON kids (label);
  CREATE VIEW sizes AS SELECT id, size FROM kids;
  CREATE TRIGGER born AFTER INSERT ON parents BEGIN
    INSERT INTO kids (parent, label) VALUES (new.id, 'born');
  END;
  INSERT INTO parents VALUES (1, 'a'), (2, 'b');
  UPDATE kids SET size = id * 10, note = 'n' || id;
`

function main(name: string): RelationRef {
  return { schema: "main", name }
}

const parents = main("parents")
const kids = main("kids")

/** A table as a form receives it, or null when the catalog does not have it. */
async function partsOf(connection: Connection, ref: RelationRef): Promise<TableParts | null> {
  const { relations, foreignKeys } = await catalog.refresh(connection)
  const relation = relations.find(({ schema, name }) => schema === ref.schema && name === ref.name)
  if (relation === undefined) {
    return null
  }
  const touches = ({ schema, name }: RelationRef) => schema === ref.schema && name === ref.name
  return {
    relation,
    detail: await catalog.detail(connection, ref),
    foreignKeys: foreignKeys.filter(({ from, to }) => touches(from) || touches(to)),
  }
}

async function planOf(connection: Connection, change: StructureChange): Promise<StructurePlan> {
  const table = change.kind === "create-table" ? null : await partsOf(connection, change.relation)
  return rules.plan(connection, change, table)
}

/** Writes the SQL of a change, and runs it. */
async function make(connection: Connection, change: StructureChange): Promise<StructurePlan> {
  const plan = await planOf(connection, change)
  const result = await data.changeStructure(connection, plan)
  assert.ok(result.ok, result.ok ? "" : result.message)
  assert.equal(result.warning, null)
  return plan
}

/** The reason of a change that no SQL is written for. */
async function refusalOf(connection: Connection, change: StructureChange): Promise<string> {
  const error = await errorOf(planOf(connection, change))
  assert.ok(error instanceof RefusedError, String(error))
  return error.message
}

/** The reason of a change that SQLite refuses, which leaves the file as it was. */
async function failureOf(connection: Connection, change: StructureChange): Promise<string> {
  const before = await schemaOf(connection)
  const plan = await planOf(connection, change)
  const result = await data.changeStructure(connection, plan)
  if (result.ok) {
    throw new Error("The table was changed.")
  }
  assert.equal(result.kept, 0)
  assert.equal(await schemaOf(connection), before)
  return result.message
}

/** Everything that the file has, as SQL. */
async function schemaOf(connection: Connection): Promise<string> {
  const sql = "SELECT group_concat(sql, '; ') FROM (SELECT sql FROM sqlite_schema ORDER BY name)"
  return (await readValue(connection, sql)) ?? ""
}

async function definitionOf(connection: Connection, name: string): Promise<string> {
  const { rows } = await connection.execute("SELECT sql FROM sqlite_schema WHERE name = ?1", [name])
  return rows[0]?.[0] ?? "none"
}

const sqlOf = ({ statements }: StructurePlan) => statements.map(({ sql }) => sql)

function column(name: string, type: string, more: Partial<NewColumn> = {}): NewColumn {
  return {
    name,
    type,
    nullable: more.nullable ?? true,
    defaultValue: more.defaultValue ?? null,
    identity: more.identity ?? null,
    expression: more.expression ?? null,
  }
}

function addColumn(relation: RelationRef, added: NewColumn): StructureChange {
  return { kind: "add-column", relation, column: added }
}

function edits(more: Partial<ColumnEdits>): ColumnEdits {
  return {
    name: more.name ?? null,
    type: more.type ?? null,
    convertWith: more.convertWith ?? null,
    nullable: more.nullable ?? null,
    defaultValue: more.defaultValue ?? null,
  }
}

function changeColumn(name: string, to: Partial<ColumnEdits>): StructureChange {
  return { kind: "change-column", relation: kids, column: name, to: edits(to) }
}

function dropColumn(relation: RelationRef, name: string): StructureChange {
  return { kind: "drop-column", relation, column: name }
}

function key(text: string, descending = false): NewIndexKey {
  return { kind: "column", text, descending }
}

function addIndex(keys: readonly NewIndexKey[], more: Partial<NewIndex> = {}): StructureChange {
  return {
    kind: "add-index",
    relation: kids,
    index: {
      name: more.name ?? null,
      unique: more.unique ?? false,
      method: more.method ?? null,
      keys,
      condition: more.condition ?? null,
    },
  }
}

function primaryKey(...columns: string[]): NewConstraint {
  return { kind: "primary-key", name: null, columns }
}

function check(condition: string): NewConstraint {
  return { kind: "check", name: null, condition }
}

function foreignKey(
  from: string,
  to: RelationRef,
  referenced: string,
  onDelete: ForeignKeyAction = "no-action",
): NewConstraint {
  return {
    kind: "foreign-key",
    name: null,
    columns: [from],
    to,
    referencedColumns: [referenced],
    onUpdate: "no-action",
    onDelete,
  }
}

function create(
  name: string,
  columns: readonly NewColumn[],
  constraints: readonly NewConstraint[] = [],
): StructureChange {
  return { kind: "create-table", relation: main(name), columns, constraints }
}

test("the engine gives these rules, and what its forms do not have has a sentence", () => {
  assert.ok(sqliteEngine.structure !== null)
  const offers = rules.offers({ version: "3.53.4", versionNumber: 3053004, encrypted: false })
  same([offers.identities, offers.indexMethods, offers.conversions], [["by-default"], [], false])
  same(
    offers.missing.map(({ form }) => form),
    ["new-column", "change-column", "index"],
  )
})

describe("a new table", () => {
  test("has its columns and its constraints, with names that we choose", async () => {
    await withFile(setup, async (connection) => {
      const plan = await make(
        connection,
        create(
          "shipments",
          [
            column("id", "integer", { nullable: false, identity: "by-default" }),
            column("parent", "INT", { nullable: false }),
            column("carrier", "TEXT", { nullable: false, defaultValue: "'post; or -- not'" }),
            column("made", "TEXT", { defaultValue: "datetime('now')" }),
            column("paid", "INT", { defaultValue: "-1" }),
            column("due", "INT", { expression: "paid + 1" }),
            column("order", "", { defaultValue: "(1 + 1)" }),
          ],
          [
            primaryKey("id"),
            foreignKey("parent", parents, "id", "set-default"),
            { kind: "unique", name: "once", columns: ["parent", "carrier"] },
            check("paid > -2"),
            check("PAID < 100"),
            check("paid <> parent"),
          ],
        ),
      )
      same(sqlOf(plan), [
        `CREATE TABLE main.shipments (
  id integer CONSTRAINT shipments_pkey PRIMARY KEY,
  parent INT NOT NULL,
  carrier TEXT NOT NULL DEFAULT 'post; or -- not',
  made TEXT DEFAULT (datetime('now')),
  paid INT DEFAULT -1,
  due INT GENERATED ALWAYS AS (paid + 1) VIRTUAL,
  "order" DEFAULT (1 + 1),
  CONSTRAINT shipments_parent_fkey FOREIGN KEY (parent) REFERENCES parents (id) ON DELETE SET DEFAULT,
  CONSTRAINT once UNIQUE (parent, carrier),
  CONSTRAINT shipments_paid_check CHECK (paid > -2),
  CONSTRAINT shipments_paid_check1 CHECK (PAID < 100),
  CONSTRAINT shipments_check CHECK (paid <> parent)
)`,
        "PRAGMA main.foreign_key_check(shipments)",
      ])
      same(
        plan.statements.map(({ changes }) => changes),
        [true, false],
      )
      same([plan.before, plan.after, plan.losses, plan.warnings], [[], [], [], []])

      const made = await partsOf(connection, main("shipments"))
      assert.ok(made !== null)
      assert.equal(made.relation.columns[0]?.identity, "by-default")
      assert.equal(made.relation.primaryKey?.name, "shipments_pkey")
      same(
        made.foreignKeys.map(({ name, onDelete }) => [name, onDelete]),
        [["shipments_parent_fkey", "set-default"]],
      )
      await connection.query("INSERT INTO shipments (parent) VALUES (1), (2)")
      const sql = `SELECT group_concat(id || carrier || paid || due || "order", ', ') FROM shipments`
      assert.equal(await readValue(connection, sql), "1post; or -- not-102, 2post; or -- not-102")
    })
  })

  test("is numbered without a primary key in the form, and can point to itself", async () => {
    await withFile(setup, async (connection) => {
      const tree = create(
        'my "tree"',
        [column("id", "INTEGER", { identity: "by-default" }), column("up", "INT")],
        [foreignKey("up", main('my "tree"'), "id", "cascade")],
      )
      same(sqlOf(await make(connection, tree)), [
        `CREATE TABLE main."my ""tree""" (
  id INTEGER CONSTRAINT "my ""tree""_pkey" PRIMARY KEY,
  up INT,
  CONSTRAINT "my ""tree""_up_fkey" FOREIGN KEY (up) REFERENCES "my ""tree""" (id) ON DELETE CASCADE
)`,
        `PRAGMA main.foreign_key_check("my ""tree""")`,
      ])
    })
  })

  test("that SQLite would not number is refused, as it would say nothing of it", async () => {
    await withFile(setup, async (connection) => {
      const id = column("id", "INTEGER", { identity: "by-default" })
      const sentence =
        "SQLite only numbers a column of the type INTEGER that is the whole primary key of its table. Change id or the primary key."
      for (const change of [
        create("t", [column("id", "INT", { identity: "by-default" })]),
        create("t", [id, column("b", "TEXT")], [primaryKey("b")]),
        create("t", [id, column("b", "TEXT")], [primaryKey("id", "b")]),
        create("t", [id, column("b", "INTEGER", { identity: "by-default" })]),
      ]) {
        assert.equal(await refusalOf(connection, change), sentence)
      }
      const always = create("t", [column("id", "INTEGER", { identity: "always" })])
      assert.match(await refusalOf(connection, always), /^SQLite numbers id only when a row gives/)
    })
  })

  test("leaves nothing when a foreign key points to what is no key, or to another file", async () => {
    await withFile(setup, async (connection) => {
      const columns = [column("a", "INT")]
      assert.equal(
        await failureOf(connection, create("t", columns, [foreignKey("a", kids, "size")])),
        'foreign key mismatch - "t" referencing "kids". Nothing was changed.',
      )
      const far = foreignKey("a", { schema: "other", name: "b" }, "id")
      assert.equal(
        await refusalOf(connection, create("t", columns, [far])),
        "A foreign key of SQLite only points to a table of the same file, and other.b is in another one.",
      )
      assert.equal(
        await failureOf(connection, create("KIDS", columns)),
        "table KIDS already exists. Nothing was changed.",
      )
    })
  })
})

describe("a new name", () => {
  test("of a table is followed by what uses it, whatever the settings of the session", async () => {
    for (const legacy of ["OFF", "ON"]) {
      await withFile(setup, async (connection) => {
        await connection.query(
          `PRAGMA legacy_alter_table = ${legacy}; PRAGMA foreign_keys = ${legacy === "ON" ? "OFF" : "ON"}`,
        )
        const plan = await make(connection, {
          kind: "rename-table",
          relation: parents,
          name: "old people",
        })
        same(sqlOf(plan), ['ALTER TABLE main.parents\n  RENAME TO "old people"'])
        same(plan.before, legacy === "ON" ? ["PRAGMA legacy_alter_table = OFF"] : [])
        same(plan.after, legacy === "ON" ? ["PRAGMA legacy_alter_table = ON"] : [])
        same(plan.warnings, ["Programs that use the name parents have to be changed."])
        const isLegacy = await readValue(connection, "PRAGMA legacy_alter_table")
        assert.equal(isLegacy, legacy === "ON" ? "1" : "0")
        assert.match(await definitionOf(connection, "kids"), /REFERENCES "old people" \(id\)/)
        await connection.query(`INSERT INTO "old people" VALUES (3, 'c')`)
        assert.equal(await readValue(connection, "SELECT count(*) FROM kids"), "3")
      })
    }
  })

  test("of a table keeps its rows, its indexes and the count of AUTOINCREMENT", async () => {
    await withFile(setup, async (connection) => {
      await connection.query("DELETE FROM kids WHERE id = 2")
      await make(connection, { kind: "rename-table", relation: kids, name: "children" })
      await connection.query("INSERT INTO children (label) VALUES ('c')")
      const ids = "SELECT group_concat(id) FROM children"
      assert.equal(await readValue(connection, ids), "1,3")
      assert.match(await definitionOf(connection, "kids_label"), /ON "children" \(label\)/)
      assert.equal(await readValue(connection, "SELECT count(*) FROM sizes"), "2")
    })
  })

  test("that is taken or empty is refused", async () => {
    await withFile(setup, async (connection) => {
      const rename = (name: string): StructureChange => ({
        kind: "rename-table",
        relation: kids,
        name,
      })
      assert.equal(
        await failureOf(connection, rename("parents")),
        "there is already another table or index with this name: parents. Nothing was changed.",
      )
      const empty = "A name is empty. Write at least one letter."
      assert.equal(await refusalOf(connection, rename(" ")), empty)
      assert.equal(await refusalOf(connection, changeColumn("size", { name: "" })), empty)
    })
  })

  test("of a column is followed by what uses it", async () => {
    await withFile(setup, async (connection) => {
      const plan = await make(connection, changeColumn("size", { name: "how big" }))
      same(sqlOf(plan), ['ALTER TABLE main.kids\n  RENAME COLUMN size TO "how big"'])
      same(plan.warnings, ["Programs that use the name size have to be changed."])
      assert.match(await definitionOf(connection, "kids"), /twice INT AS \("how big" \* 2\)/)
      assert.match(await definitionOf(connection, "sizes"), /SELECT id, "how big" FROM kids/)
      assert.equal(await readValue(connection, 'SELECT sum("how big") FROM kids'), "30")
      const code: StructureChange = {
        kind: "change-column",
        relation: parents,
        column: "id",
        to: edits({ name: "number" }),
      }
      await make(connection, code)
      assert.match(await definitionOf(connection, "kids"), /REFERENCES parents \(number\)/)
    })
  })
})

describe("dropping a table", () => {
  const drop = (relation: RelationRef): StructureChange => ({ kind: "drop-table", relation })

  test("says what is lost, and what can stop working", async () => {
    await withFile(setup, async (connection) => {
      const first = await planOf(connection, drop(kids))
      same(first.losses, ["The table main.kids is dropped, with all its rows."])
      await connection.query("ANALYZE")
      const plan = await make(connection, drop(kids))
      same(sqlOf(plan), ["DROP TABLE main.kids"])
      same(plan.losses, ["The table main.kids is dropped, with about 2 rows."])
      same(plan.warnings, [
        "The view sizes names it, and can stop working.",
        "The trigger born names it, and can stop working.",
      ])
      assert.equal(await definitionOf(connection, "kids"), "none")
      assert.equal(await definitionOf(connection, "kids_label"), "none")
      assert.equal(await readValue(connection, "SELECT count(*) FROM parents"), "2")
    })
  })

  test("is refused when others reference it, and none of their rows is deleted", async () => {
    await withFile(setup, async (connection) => {
      for (const keys of ["ON", "OFF"]) {
        await connection.query(`PRAGMA foreign_keys = ${keys}`)
        assert.equal(
          await refusalOf(connection, drop(parents)),
          "main.parents cannot be dropped: the foreign key kids_parent of main.kids (parent) points to it. The rows there would be deleted, or point to nothing. Drop what points to it first.",
        )
      }
      await connection.query(
        `CREATE TABLE a (x INT, y TEXT, FOREIGN KEY (x, y) REFERENCES "PARENTS" (id, code))`,
      )
      assert.match(
        await refusalOf(connection, drop(parents)),
        /: foreign key 0 of main\.a \(x, y\) points to it, and so does 1 other\. The rows/,
      )
      assert.equal(await readValue(connection, "SELECT count(*) FROM kids"), "2")
      assert.equal(await readValue(connection, "SELECT count(*) FROM parents"), "2")
    })
  })

  test("is refused when another program makes a reference to it meanwhile", async () => {
    await withFile("CREATE TABLE alone (id INTEGER PRIMARY KEY)", async (connection, file) => {
      const plan = await planOf(connection, drop(main("alone")))
      const other = await openFile(file)
      await other.query(`
        INSERT INTO alone VALUES (1);
        CREATE TABLE later (a INT REFERENCES alone (id) ON DELETE CASCADE);
        INSERT INTO later VALUES (1)`)
      await other.close()
      const result = await data.changeStructure(connection, plan)
      assert.ok(!result.ok)
      assert.match(result.message, /^The table was changed by someone else since it was read\./)
      assert.equal(await readValue(connection, "SELECT count(*) FROM later"), "1")
    })
  })

  test("works for one whose rows reference each other, and puts foreign_keys back", async () => {
    const tree = `
      CREATE TABLE tree (id INTEGER PRIMARY KEY, up INT NOT NULL REFERENCES tree ON DELETE RESTRICT);
      INSERT INTO tree VALUES (1, 1), (2, 1)`
    await withFile(tree, async (connection) => {
      const plan = await make(connection, drop(main("tree")))
      same([plan.before, plan.after], [["PRAGMA foreign_keys = OFF"], ["PRAGMA foreign_keys = ON"]])
      assert.equal(await readValue(connection, "PRAGMA foreign_keys"), "1")
      assert.equal(await schemaOf(connection), "")
    })
  })
})

describe("a new column", () => {
  test("is added with its default, or computed from others", async () => {
    await withFile(setup, async (connection) => {
      const plans = [
        await make(
          connection,
          addColumn(kids, column("state", "TEXT", { nullable: false, defaultValue: "'new'" })),
        ),
        await make(connection, addColumn(kids, column("half", "REAL", { expression: "size / 2" }))),
        await make(connection, addColumn(kids, column("anything", " "))),
      ]
      same(plans.flatMap(sqlOf), [
        "ALTER TABLE main.kids\n  ADD COLUMN state TEXT NOT NULL DEFAULT 'new'",
        "ALTER TABLE main.kids\n  ADD COLUMN half REAL GENERATED ALWAYS AS (size / 2) VIRTUAL",
        "ALTER TABLE main.kids\n  ADD COLUMN anything",
      ])
      const sql = "SELECT group_concat(state || half || coalesce(anything, '-')) FROM kids"
      assert.equal(await readValue(connection, sql), "new5.0-,new10.0-")
    })
  })

  test("that the rows cannot take changes nothing, and none can be numbered", async () => {
    await withFile(setup, async (connection) => {
      assert.equal(
        await failureOf(connection, addColumn(kids, column("a", "INT", { nullable: false }))),
        "Cannot add a NOT NULL column with default value NULL. Nothing was changed.",
      )
      const made = column("made", "TEXT", { defaultValue: "CURRENT_TIMESTAMP" })
      assert.equal(
        await failureOf(connection, addColumn(kids, made)),
        "Cannot add a column with non-constant default. Nothing was changed.",
      )
      const numbered = column("n", "INTEGER", { identity: "by-default" })
      assert.match(
        await refusalOf(connection, addColumn(kids, numbered)),
        /^SQLite only numbers the rows of a new table/,
      )
    })
  })
})

describe("dropping a column", () => {
  test("takes its values, and leaves the others", async () => {
    await withFile(setup, async (connection) => {
      const plan = await make(connection, dropColumn(kids, "note"))
      same(sqlOf(plan), ["ALTER TABLE main.kids\n  DROP COLUMN note"])
      same(plan.losses, ["The column note is dropped, with its value in all its rows."])
      const parts = await partsOf(connection, kids)
      same(
        parts?.relation.columns.map(({ name }) => name),
        ["id", "parent", "label", "size", "twice"],
      )
      assert.equal(await readValue(connection, "SELECT sum(size) FROM kids"), "30")
    })
  })

  test("is refused while something uses it, and the message says what", async () => {
    await withFile(setup, async (connection) => {
      assert.equal(
        await refusalOf(connection, dropColumn(kids, "label")),
        "The index kids_label uses label. Drop the index first.",
      )
      for (const [relation, name, where] of [
        [kids, "id", "the primary key"],
        [kids, "parent", "a foreign key"],
        [parents, "code", "a unique constraint"],
      ] as const) {
        assert.equal(
          await refusalOf(connection, dropColumn(relation, name)),
          `To drop ${name}, which is in ${where}, SQLite needs the table to be created again, which the forms cannot do yet. Write the statements in the SQL panel.`,
        )
      }
      // SQLite finds these by itself.
      assert.match(
        await failureOf(connection, dropColumn(kids, "size")),
        /after drop column: no such column: size\. Nothing was changed\.$/,
      )
    })
  })
})

describe("an index", () => {
  test("is created on columns and expressions, for a part of the rows, and dropped", async () => {
    await withFile(setup, async (connection) => {
      const lower: NewIndexKey = { kind: "expression", text: "lower(note)", descending: false }
      const plan = await make(
        connection,
        addIndex([key("size", true), lower], { unique: true, condition: "size > 0" }),
      )
      same(sqlOf(plan), [
        `CREATE UNIQUE INDEX main.kids_size_lower_idx
  ON kids (size DESC, (lower(note)))
  WHERE size > 0`,
      ])
      same(plan.warnings, ["Nobody can write in the file until the index is built."])
      const parts = await partsOf(connection, kids)
      const index = parts?.detail.indexes.find(({ name }) => name === "kids_size_lower_idx")
      same(
        [index?.unique, index?.keys, index?.condition],
        [true, ["size DESC", "(lower(note))"], "size > 0"],
      )

      const name = "kids_size_lower_idx"
      const dropped = await make(connection, { kind: "drop-index", relation: kids, name })
      same(sqlOf(dropped), ["DROP INDEX main.kids_size_lower_idx"])
      same(dropped.losses, ["The index kids_size_lower_idx is dropped."])
      assert.equal(await definitionOf(connection, name), "none")
    })
  })

  test("without a name gets one that is free", async () => {
    await withFile(setup, async (connection) => {
      const names: string[] = []
      for (const name of [null, null, "Mine"]) {
        const plan = await make(connection, addIndex([key("size")], { name }))
        names.push(/INDEX main\.(\S+)/.exec(sqlOf(plan)[0] ?? "")?.[1] ?? "")
      }
      same(names, ["kids_size_idx", "kids_size_idx1", "Mine"])
    })
  })

  test("that the rows break, and one of a constraint, change nothing", async () => {
    await withFile(setup, async (connection) => {
      assert.equal(
        await failureOf(connection, addIndex([key("label")], { unique: true })),
        "UNIQUE constraint failed: kids.label. Nothing was changed.",
      )
      assert.equal(
        await refusalOf(connection, addIndex([key("size")], { method: "hash" })),
        "SQLite has one kind of index, so there is no method to choose.",
      )
      const drop = (relation: RelationRef, name: string): StructureChange => ({
        kind: "drop-index",
        relation,
        name,
      })
      assert.match(
        await refusalOf(connection, drop(parents, "sqlite_autoindex_parents_1")),
        /^The index sqlite_autoindex_parents_1 belongs to a constraint\./,
      )
      assert.equal(
        await refusalOf(connection, drop(parents, "kids_label")),
        "main.parents has no index kids_label. Read its structure again.",
      )
    })
  })
})

test("what needs the table to be created again is refused, with the reason", async () => {
  await withFile(setup, async (connection) => {
    const reason =
      "SQLite needs the table to be created again, which the forms cannot do yet. Write the statements in the SQL panel."
    for (const to of [
      { type: "INT" },
      { name: "b", nullable: false },
      { defaultValue: { sql: null } },
      { convertWith: "1" },
    ]) {
      assert.equal(
        await refusalOf(connection, changeColumn("note", to)),
        `To change more than the name of note, ${reason}`,
      )
    }
    assert.equal(
      await refusalOf(connection, changeColumn("note", {})),
      "Nothing changes in note. Change its name first.",
    )
    assert.equal(
      await refusalOf(connection, {
        kind: "add-constraint",
        relation: kids,
        constraint: check("size > 0"),
      }),
      `To add a constraint to main.kids, ${reason}`,
    )
    assert.equal(
      await refusalOf(connection, {
        kind: "drop-constraint",
        relation: kids,
        name: "kids_parent",
        of: "foreign-key",
      }),
      `To drop a constraint of main.kids, ${reason}`,
    )
  })
})

test("only the tables of the file are changed, and a virtual one is not", async () => {
  await withFile(setup, async (connection, file) => {
    const other = newFile(dirname(file), "other.db")
    await connection.query(`
      CREATE VIRTUAL TABLE words USING fts5 (word);
      ATTACH '${join(other).replaceAll("'", "''")}' AS other;
      CREATE TABLE other.far (id INT);
      CREATE TEMP TABLE short (id INT)`)
    const cases: readonly (readonly [RelationRef, RegExp])[] = [
      [main("words"), /^main\.words is a virtual table: the module that stores it decides/],
      [{ schema: "other", name: "far" }, /^other\.far is in an attached file, and the forms only/],
      [{ schema: "temp", name: "short" }, /is a temporary table, and the forms only change/],
      [main("sizes"), /^The forms only change tables\./],
      [main("gone"), /^There is no table main\.gone any more\./],
    ]
    for (const [relation, reason] of cases) {
      const changes: readonly StructureChange[] = [
        { kind: "rename-table", relation, name: "b" },
        { kind: "drop-table", relation },
        addColumn(relation, column("b", "INT")),
        dropColumn(relation, "id"),
      ]
      for (const change of changes) {
        assert.match(await refusalOf(connection, change), reason)
      }
    }
    for (const schema of ["other", "temp"]) {
      const change: StructureChange = {
        kind: "create-table",
        relation: { schema, name: "t" },
        columns: [column("a", "INT")],
        constraints: [],
      }
      assert.match(await refusalOf(connection, change), /the forms only change/)
    }
  })
})

test("a temporary trigger on a table refuses it, and one on a temporary table does not", async () => {
  await withFile(setup, async (connection) => {
    const rename: StructureChange = { kind: "rename-table", relation: kids, name: "b" }
    await connection.query("CREATE TEMP TRIGGER watch AFTER DELETE ON kids BEGIN SELECT 1; END")
    assert.equal(
      await refusalOf(connection, rename),
      "main.kids has the temporary trigger watch, which a change could drop or break. Drop it first, or connect again.",
    )
    await connection.query(`
      DROP TRIGGER watch;
      CREATE TEMP TABLE kids (id INT);
      CREATE TEMP TRIGGER watch AFTER DELETE ON kids BEGIN SELECT 1; END`)
    await make(connection, addIndex([key("size")]))
    assert.match(await definitionOf(connection, "kids_size_idx"), /ON kids \(size\)/)
    // SQLite looks for the columns of the indexes in the temporary table, and changes nothing.
    assert.match(
      await failureOf(connection, rename),
      /^error in index .* no such column: \w+\. Nothing was changed\.$/,
    )
  })
})

test("SQL that reaches past its place is refused wherever it is typed", async () => {
  await withFile(setup, async (connection) => {
    const bad = "1); DROP TABLE kids; --"
    const expression: NewIndexKey = { kind: "expression", text: bad, descending: false }
    for (const [change, what] of [
      [addColumn(kids, column("a", bad)), "the type of a"],
      [addColumn(kids, column("a", "INT", { defaultValue: bad })), "the default of a"],
      [addColumn(kids, column("a", "INT", { expression: bad })), "the expression of a"],
      [create("t", [column("a", "INT")], [check(bad)]), "the condition of the check"],
      [addIndex([expression]), "the expression of the index"],
      [addIndex([key("size")], { condition: bad }), "the condition of the index"],
    ] as const) {
      const message = await refusalOf(connection, change)
      assert.equal(message, `Check ${what}. A ) closes nothing. Remove it, or open it before.`)
    }
    const two = addColumn(kids, column("a", "INT", { defaultValue: "0, DROP COLUMN note" }))
    assert.match(await refusalOf(connection, two), /^Check the default of a\. A comma adds/)
  })
})

test("nothing runs when another program changed the table, or the index, meanwhile", async () => {
  await withFile(setup, async (connection, file) => {
    const changes: readonly StructureChange[] = [
      { kind: "rename-table", relation: kids, name: "b" },
      addColumn(kids, column("b", "INT")),
      changeColumn("note", { name: "b" }),
      dropColumn(kids, "note"),
      addIndex([key("size")]),
      { kind: "drop-index", relation: kids, name: "kids_label" },
    ]
    const plans: StructurePlan[] = []
    for (const change of changes) {
      plans.push(await planOf(connection, change))
    }
    const other = await openFile(file)
    await other.query(`
      ALTER TABLE kids ADD COLUMN later INT;
      DROP INDEX kids_label;
      CREATE INDEX kids_label ON kids (label, size)`)
    await other.close()
    const before = await schemaOf(connection)
    for (const plan of plans) {
      const result = await data.changeStructure(connection, plan)
      assert.ok(!result.ok)
      assert.match(result.message, /^The table was changed by someone else since it was read\./)
    }
    assert.equal(await schemaOf(connection), before)
  })
})
