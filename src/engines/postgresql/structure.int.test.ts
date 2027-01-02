// Changes tables on a real server, and reads the result back from its catalog.
// `test/connection-native.int.test.ts` compiles this file and runs it again as a native executable.
import assert from "node:assert/strict"
import { test } from "node:test"
import { connectionsTo, same } from "../../../test/helpers/connection.ts"
import { createTestDatabase } from "../../../test/helpers/db.ts"
import {
  type Column,
  type ColumnEdits,
  type Connection,
  type NewColumn,
  type NewConstraint,
  type NewIndex,
  type RelationRef,
  relationRef,
  type StructureChange,
  type StructureFailure,
  type StructurePlan,
  type TableParts,
} from "../../core/index.ts"
import { createCatalogService } from "./catalog.ts"
import { createDataService } from "./data.ts"
import { postgresqlStructure } from "./structure.ts"

const db = createTestDatabase()
db.psql(`
  CREATE TABLE owners (id int PRIMARY KEY, label text);
  INSERT INTO owners VALUES (1, 'one'), (2, 'two');
  CREATE TABLE parts (id int, place int, label text, PRIMARY KEY (id, place))
    PARTITION BY RANGE (id);
  CREATE TABLE parts_low PARTITION OF parts FOR VALUES FROM (0) TO (10);
  CREATE TABLE parts_high PARTITION OF parts FOR VALUES FROM (10) TO (20);
  INSERT INTO parts VALUES (1, 1, 'a'), (11, 1, 'b')`)
const { targetWith, withConnection } = connectionsTo(db)
const catalog = createCatalogService()
const data = createDataService(catalog)

const inPublic = (name: string): RelationRef => ({ schema: "public", name })

/** A table as the forms receive it, read from the server each time. */
async function read(connection: Connection, { schema, name }: RelationRef): Promise<TableParts> {
  const { relations, foreignKeys } = await catalog.refresh(connection)
  const relation = relations.find((one) => one.schema === schema && one.name === name)
  if (relation === undefined) {
    throw new Error(`There is no ${name}.`)
  }
  const isTable = (one: RelationRef) => one.schema === schema && one.name === name
  return {
    relation,
    detail: await catalog.detail(connection, relationRef(relation)),
    foreignKeys: foreignKeys.filter(({ from, to }) => isTable(from) || isTable(to)),
  }
}

/** Writes the plan of a change, and runs nothing. */
async function planOf(connection: Connection, change: StructureChange): Promise<StructurePlan> {
  const table = change.kind === "create-table" ? null : await read(connection, change.relation)
  return postgresqlStructure.plan(connection, change, table)
}

/** Makes a change that must work, and gives its plan. */
async function make(connection: Connection, change: StructureChange): Promise<StructurePlan> {
  const plan = await planOf(connection, change)
  const result = await data.changeStructure(connection, plan)
  assert.ok(result.ok, result.ok ? "" : result.message)
  return plan
}

/** Tries a change that the server must refuse. */
async function refused(connection: Connection, change: StructureChange): Promise<StructureFailure> {
  const result = await data.changeStructure(connection, await planOf(connection, change))
  if (result.ok) {
    throw new Error("The table was changed.")
  }
  same([result.kept, connection.transactionState], [0, "idle"])
  return result
}

/** A column on one line. */
function told(column: Column | undefined): string {
  if (column === undefined) {
    return "none"
  }
  const { name, typeName, nullable, defaultValue, identity, generated } = column
  const words = [name, typeName, nullable ? "null" : "not null"]
  if (defaultValue !== null) words.push(`default ${defaultValue}`)
  if (identity !== null) words.push(identity)
  if (generated) words.push("computed")
  return words.join(" ")
}

const columnsOf = ({ relation }: TableParts) => relation.columns.map(told)
const columnOf = ({ relation }: TableParts, name: string) =>
  told(relation.columns.find((one) => one.name === name))
const indexesOf = ({ detail }: TableParts) => detail.indexes.map(({ name }) => name).sort()
const checksOf = ({ detail }: TableParts) => detail.checks.map(({ name }) => name).sort()

function newColumn(name: string, type: string, nullable = true): NewColumn {
  return { name, type, nullable, defaultValue: null, identity: null, expression: null }
}

function edits(
  name: string | null,
  type: string | null,
  convertWith: string | null = null,
  nullable: boolean | null = null,
  defaultValue: ColumnEdits["defaultValue"] = null,
): ColumnEdits {
  return { name, type, convertWith, nullable, defaultValue }
}

const indexOn = (column: string, name: string | null = null): NewIndex => ({
  name,
  unique: false,
  method: null,
  keys: [{ kind: "column", text: column, descending: false }],
  condition: null,
})

test("create-table: its columns and its constraints are there", async () => {
  await withConnection(targetWith(), async (connection) => {
    const relation = inPublic("shipments")
    const columns: NewColumn[] = [
      { ...newColumn("id", "bigint", false), identity: "by-default" },
      newColumn("owner_id", "integer", false),
      { ...newColumn("carrier", "text", false), defaultValue: "'a;b'" },
      { ...newColumn("Size", "numeric(10,2)"), defaultValue: "1" },
      { ...newColumn("double", "numeric"), expression: '"Size" * 2' },
    ]
    const constraints: NewConstraint[] = [
      { kind: "primary-key", name: null, columns: ["id"] },
      { kind: "unique", name: null, columns: ["owner_id", "carrier"] },
      { kind: "check", name: null, condition: '"Size" > 0' },
      {
        kind: "foreign-key",
        name: null,
        columns: ["owner_id"],
        to: inPublic("owners"),
        referencedColumns: ["id"],
        onUpdate: "restrict",
        onDelete: "cascade",
      },
    ]
    await make(connection, { kind: "create-table", relation, columns, constraints })
    const table = await read(connection, relation)
    same(columnsOf(table), [
      "id bigint not null by-default",
      "owner_id integer not null",
      "carrier text not null default 'a;b'::text",
      "Size numeric(10,2) null default 1",
      "double numeric null computed",
    ])
    same(indexesOf(table), ["shipments_owner_id_carrier_key", "shipments_pkey"])
    same(checksOf(table), ["shipments_Size_check"])
    const [key] = table.foreignKeys
    assert.equal(
      [key?.name, key?.to.name, key?.onUpdate, key?.onDelete].join(" "),
      "shipments_owner_id_fkey owners restrict cascade",
    )
  })
})

test("rename-table and drop-table", async () => {
  await withConnection(targetWith(), async (connection) => {
    db.psql("CREATE TABLE early (id int PRIMARY KEY); INSERT INTO early VALUES (1)")
    await make(connection, {
      kind: "rename-table",
      relation: inPublic("early"),
      name: "Late one",
    })
    const relation = inPublic("Late one")
    same(columnsOf(await read(connection, relation)), ["id integer not null"])
    await make(connection, { kind: "drop-table", relation })
    const { relations } = await catalog.refresh(connection)
    same(relations.filter(({ name }) => name === "early" || name === "Late one").length, 0)
  })
})

test("a table that a view reads is not dropped, and the server says which view", async () => {
  await withConnection(targetWith(), async (connection) => {
    db.psql("CREATE TABLE seen (id int); CREATE VIEW seeing AS SELECT id FROM seen")
    const { error } = await refused(connection, {
      kind: "drop-table",
      relation: inPublic("seen"),
    })
    assert.match(error?.detail ?? "", /view seeing depends on table seen/)
    same(columnsOf(await read(connection, inPublic("seen"))), ["id integer null"])
  })
})

test("add-column: the rows that exist receive the default", async () => {
  await withConnection(targetWith(), async (connection) => {
    db.psql("CREATE TABLE added (id int); INSERT INTO added VALUES (1), (2)")
    const relation = inPublic("added")
    const add = async (column: NewColumn) =>
      make(connection, { kind: "add-column", relation, column })
    await add({ ...newColumn("note", "varchar(20)", false), defaultValue: "'new'" })
    await add({ ...newColumn("number", "bigint"), identity: "always" })
    await add({ ...newColumn("twice", "int"), expression: "id * 2" })
    same(columnsOf(await read(connection, relation)), [
      "id integer null",
      "note character varying(20) not null default 'new'::character varying",
      "number bigint not null always",
      "twice integer null computed",
    ])
    assert.equal(db.psql("SELECT note, twice FROM added ORDER BY id"), "new|2\nnew|4")
  })
})

test("change-column: only what changed is changed", async () => {
  await withConnection(targetWith(), async (connection) => {
    db.psql(`
      CREATE TABLE changed (id int, note text COLLATE "C" NOT NULL DEFAULT 'a');
      COMMENT ON COLUMN changed.note IS 'kept';
      INSERT INTO changed VALUES (1, 'abcdef')`)
    const relation = inPublic("changed")
    const change = async (column: string, to: ColumnEdits) =>
      make(connection, { kind: "change-column", relation, column, to })
    const note = async () => columnOf(await read(connection, relation), "note")

    await change("note", edits(null, "varchar(6)"))
    assert.equal(await note(), "note character varying(6) not null default 'a'::text")
    assert.equal(
      db.psql(`
        SELECT l.collname, col_description(a.attrelid, a.attnum)
        FROM pg_attribute AS a JOIN pg_collation AS l ON l.oid = a.attcollation
        WHERE a.attrelid = 'changed'::regclass AND a.attname = 'note'`),
      "C|kept",
    )
    await change("note", edits(null, null, null, true))
    assert.equal(await note(), "note character varying(6) null default 'a'::text")
    await change("note", edits(null, null, null, null, { sql: null }))
    assert.equal(await note(), "note character varying(6) null")
    await change("note", edits("Remark", null, null, false, { sql: "'b'" }))
    same(columnsOf(await read(connection, relation)), [
      "id integer null",
      "Remark character varying(6) not null default 'b'::character varying",
    ])
    assert.equal(db.psql('SELECT "Remark" FROM changed'), "abcdef")
  })
})

test("a text that is too long for the new type is refused, and nothing changes", async () => {
  await withConnection(targetWith(), async (connection) => {
    db.psql("CREATE TABLE long (note text); INSERT INTO long VALUES ('abcdef')")
    const relation = inPublic("long")
    const change = (to: ColumnEdits): StructureChange => ({
      kind: "change-column",
      relation,
      column: "note",
      to,
    })
    const { message, error } = await refused(connection, change(edits(null, "varchar(3)")))
    assert.equal(error?.problem, "value")
    assert.match(
      message,
      /^value too long for type character varying\(3\)\. Nothing was changed\.$/,
    )
    same(columnsOf(await read(connection, relation)), ["note text null"])
    assert.equal(db.psql("SELECT note FROM long"), "abcdef")

    // What the user types is what runs.
    await make(connection, change(edits(null, "varchar(3)", "left(note, 3)")))
    assert.equal(db.psql("SELECT note FROM long"), "abc")
  })
})

test("a type and a default change together when the old default cannot be converted", async () => {
  await withConnection(targetWith(), async (connection) => {
    db.psql("CREATE TABLE sized (size text DEFAULT 'small'); INSERT INTO sized VALUES ('12')")
    const relation = inPublic("sized")
    const change = (to: ColumnEdits): StructureChange => ({
      kind: "change-column",
      relation,
      column: "size",
      to,
    })
    // The server says what to write in the form.
    const { error } = await refused(connection, change(edits(null, "integer")))
    assert.match(error?.hint ?? "", /USING size::integer/)
    const alone = await refused(connection, change(edits(null, "integer", "size::integer")))
    assert.match(alone.message, /^default for column "size" cannot be cast automatically/)

    await make(connection, change(edits(null, "integer", "size::integer", null, { sql: "7" })))
    same(columnsOf(await read(connection, relation)), ["size integer null default 7"])
    assert.equal(db.psql("SELECT size + 1 FROM sized"), "13")
  })
})

test("what a conversion can change is said before it runs", async () => {
  await withConnection(targetWith(), async (connection) => {
    db.psql(`
      CREATE TABLE converted (small int, price numeric(10,2), ratio float8, at timestamptz)`)
    const relation = inPublic("converted")
    const said = async (column: string, type: string, convertWith: string | null = null) => {
      const to = edits(null, type, convertWith)
      const plan = await planOf(connection, { kind: "change-column", relation, column, to })
      const [first = "", ...others] = plan.warnings
      assert.match(first, /^Nobody can read or write public\.converted while its rows are conv/)
      return [...plan.losses, ...others].join(" ")
    }
    const rounded = "Numbers can be rounded."
    for (const [column, type, expected] of [
      ["small", "bigint", ""],
      ["small", "numeric(8,2)", ""],
      ["small", "double precision", ""],
      ["small", "real", rounded],
      ["small", "text", ""],
      ["price", "int", rounded],
      ["price", "decimal(12, 1)", rounded],
      ["price", "numeric(12,3)", ""],
      ["price", "numeric", ""],
      ["price", "numeric(8)", rounded],
      ["ratio", "numeric(8,2)", rounded],
      ["at", "timestamptz(0)", "Fractions of a second can be rounded."],
      ["at", "timestamp", "Times are converted with the time zone of this session."],
      // The server says it when it runs.
      ["at", "no_such_type", ""],
    ] as const) {
      assert.equal(await said(column, type), expected, `${column} ${type}`)
    }
    assert.equal(
      await said("at", "date", "(at AT TIME ZONE 'UTC')::date"),
      "The time of day is removed from at.",
    )
  })
})

test("drop-column: what goes with it is named, and nothing else goes", async () => {
  await withConnection(targetWith(), async (connection) => {
    db.psql(`
      CREATE TABLE dropped (
        id int PRIMARY KEY, other int, note text NOT NULL,
        owner_id int CONSTRAINT dropped_owner REFERENCES owners,
        CONSTRAINT note_unique UNIQUE (note, other),
        CONSTRAINT note_check CHECK (note <> '' OR other > 0),
        CONSTRAINT other_check CHECK (other > 0));
      CREATE INDEX on_note ON dropped (note);
      CREATE INDEX on_lower ON dropped (lower(note));
      CREATE INDEX on_part ON dropped (other) WHERE note <> 'a';
      CREATE INDEX on_other ON dropped (other);
      CREATE STATISTICS note_statistics ON note, other FROM dropped;
      INSERT INTO dropped SELECT n, n, n FROM generate_series(1, 1200) AS n;
      ANALYZE dropped`)
    const relation = inPublic("dropped")
    const before = await read(connection, relation)
    const { losses } = await make(connection, { kind: "drop-column", relation, column: "note" })
    same(losses, [
      "The column note is dropped, with its value in about 1.2k rows.",
      "The check note_check goes with it.",
      "The index on_lower goes with it.",
      "The index on_note goes with it.",
      "The index on_part goes with it.",
      "The statistics object note_statistics goes with it.",
      "The unique constraint note_unique goes with it.",
    ])
    const after = await read(connection, relation)
    same(columnsOf(after), ["id integer not null", "other integer null", "owner_id integer null"])
    // What is gone is what was said: the index of a unique constraint has its name.
    const gone = [...indexesOf(before), ...checksOf(before)].filter(
      (name) => !indexesOf(after).includes(name) && !checksOf(after).includes(name),
    )
    same(gone, ["note_unique", "on_lower", "on_note", "on_part", "note_check"])

    const plan = await make(connection, { kind: "drop-column", relation, column: "owner_id" })
    same(plan.losses.slice(1), ["The foreign key dropped_owner goes with it."])
    same((await read(connection, relation)).foreignKeys.length, 0)
  })
})

test("add-index and drop-index, and a chosen name that is taken gets a number", async () => {
  await withConnection(targetWith(), async (connection) => {
    // Another table has the first name, and a constraint without an index the second one.
    db.psql(`
      CREATE TABLE indexed (id int, label text, CONSTRAINT indexed_label_idx1 CHECK (id > 0));
      CREATE TABLE indexed_label_idx (id int)`)
    const relation = inPublic("indexed")
    await make(connection, { kind: "add-index", relation, index: indexOn("label") })
    same(indexesOf(await read(connection, relation)), ["indexed_label_idx2"])

    const index: NewIndex = {
      name: null,
      unique: true,
      method: "btree",
      keys: [
        { kind: "expression", text: "lower(label)", descending: false },
        { kind: "column", text: "id", descending: true },
      ],
      condition: "label <> 'a;b'",
    }
    await make(connection, { kind: "add-index", relation, index })
    const { detail } = await read(connection, relation)
    assert.equal(
      detail.indexes.find(({ name }) => name === "indexed_lower_id_idx")?.definition,
      "CREATE UNIQUE INDEX indexed_lower_id_idx ON public.indexed USING btree (lower(label), id DESC) WHERE (label <> 'a;b'::text)",
    )
    await make(connection, { kind: "drop-index", relation, name: "indexed_label_idx2" })
    same(indexesOf(await read(connection, relation)), ["indexed_lower_id_idx"])
  })
})

test("add-constraint and drop-constraint: each kind", async () => {
  await withConnection(targetWith(), async (connection) => {
    db.psql("CREATE TABLE constrained (id int, owner_id int, size int)")
    const relation = inPublic("constrained")
    const add = async (constraint: NewConstraint) =>
      make(connection, { kind: "add-constraint", relation, constraint })
    await add({ kind: "primary-key", name: null, columns: ["id"] })
    await add({ kind: "unique", name: null, columns: ["owner_id", "size"] })
    await add({ kind: "check", name: null, condition: "Size > 0 AND size < 9" })
    await add({ kind: "check", name: null, condition: "size <> id" })
    await add({
      kind: "foreign-key",
      name: null,
      columns: ["owner_id"],
      to: inPublic("owners"),
      referencedColumns: ["id"],
      onUpdate: "no-action",
      onDelete: "set-null",
    })
    const made = await read(connection, relation)
    assert.equal(made.relation.primaryKey?.name, "constrained_pkey")
    same(
      made.relation.uniqueKeys.map(({ name }) => name),
      ["constrained_owner_id_size_key"],
    )
    same(checksOf(made), ["constrained_check", "constrained_size_check"])
    same(
      made.foreignKeys.map(({ name, onDelete }) => `${name} ${onDelete}`),
      ["constrained_owner_id_fkey set-null"],
    )

    const drop = async (of: NewConstraint["kind"], name: string) =>
      make(connection, { kind: "drop-constraint", relation, name, of })
    await drop("foreign-key", "constrained_owner_id_fkey")
    await drop("check", "constrained_check")
    await drop("check", "constrained_size_check")
    await drop("unique", "constrained_owner_id_size_key")
    await drop("primary-key", "constrained_pkey")
    const left = await read(connection, relation)
    same([...indexesOf(left), ...checksOf(left)], [])
    same(left.foreignKeys.length, 0)
  })
})

test("a partitioned table takes a new column and a new index", async () => {
  await withConnection(targetWith(), async (connection) => {
    const relation = inPublic("parts")
    const column: NewColumn = { ...newColumn("size", "int", false), defaultValue: "5" }
    await make(connection, { kind: "add-column", relation, column })
    await make(connection, { kind: "add-index", relation, index: indexOn("size") })
    for (const name of ["parts", "parts_low", "parts_high"]) {
      const table = await read(connection, inPublic(name))
      assert.equal(columnOf(table, "size"), "size integer not null default 5", name)
      assert.ok(indexesOf(table).includes(`${name}_size_idx`), name)
    }
    const { losses } = await planOf(connection, { kind: "drop-table", relation })
    assert.equal(losses[1], "Its 2 partitions go with it.")
  })
})

test("a table that another session uses is given up, and nothing is changed", async () => {
  await withConnection(targetWith(), async (connection) => {
    db.psql("CREATE TABLE held (id int)")
    const relation = inPublic("held")
    await withConnection(targetWith(), async (other) => {
      await other.query("BEGIN; SELECT * FROM held")
      const column = newColumn("note", "text")
      const { message } = await refused(connection, { kind: "add-column", relation, column })
      assert.equal(
        message,
        "public.held is used by another session. Nothing was changed: try again later.",
      )
      await other.query("ROLLBACK")
    })
    same(columnsOf(await read(connection, relation)), ["id integer null"])
  })
})
