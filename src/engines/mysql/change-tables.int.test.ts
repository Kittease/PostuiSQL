// Changes tables on two versions of MySQL and two of MariaDB, and reads the result back from their
// catalog. `structure.int.test.ts` is about how a plan runs, whoever wrote it.
import assert from "node:assert/strict"
import { test } from "node:test"
import { type Subject, withSubject } from "../../../test/engines/mysql/subject.ts"
import { errorOf, readValue, same } from "../../../test/helpers/connection.ts"
import { onEach, useLoginServers } from "../../../test/helpers/login-servers.ts"
import {
  type Column,
  type ColumnEdits,
  type DataService,
  type NewColumn,
  type NewConstraint,
  type NewIndex,
  RefusedError,
  type RelationRef,
  type StructureChange,
  type StructureFailure,
  type StructurePlan,
  type TableParts,
} from "../../core/index.ts"
import { createDataService as createMariadbData } from "../mariadb/data.ts"
import { createDataService as createMysqlData } from "./data.ts"

const servers = useLoginServers((server) => {
  server.run("CREATE DATABASE shop")
})

const notes: RelationRef = { schema: "shop", name: "notes" }

/** The mode of a server that is not strict, and a limit of our own, to see that both are put back. */
const mode = "NO_ENGINE_SUBSTITUTION"
const wait = "77"

/** Gives a few tables to a test, on each server. */
const onServers = (use: (subject: Subject) => Promise<void>) => {
  assert.ok(servers.length > 1)
  return onEach(servers, (server) =>
    withSubject(server, async (subject) => {
      await subject.connection.query(`
        DROP TABLE IF EXISTS shipments, notes, Notes, renamed, owners;
        CREATE TABLE owners (id INT PRIMARY KEY, label TEXT);
        INSERT INTO owners VALUES (1, 'one'), (2, 'two');
        CREATE TABLE notes (
          id INT PRIMARY KEY AUTO_INCREMENT,
          label VARCHAR(20) CHARACTER SET latin1 COLLATE latin1_bin DEFAULT 'a, b' COMMENT 'it''s, (a)',
          size DECIMAL(10,2),
          changed DATETIME NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT 'when',
          owner_id INT,
          doc JSON,
          KEY label_size (label, size),
          UNIQUE KEY one_owner (owner_id)
        );
        INSERT INTO notes VALUES
          (1, 'abcdef', 1.6, '2026-01-02 03:04:05', 1, '{"a": 1}'), (2, 'é', 2, NULL, 2, NULL);
        SET SESSION lock_wait_timeout = ${wait}, SESSION innodb_lock_wait_timeout = ${wait};
        SET SESSION sql_mode = '${mode}';
      `)
      await use(subject)
      same(await settingsOf(subject), [wait, wait, mode])
    }),
  )
}

async function settingsOf({ connection }: Subject): Promise<(string | null)[]> {
  const limits = "@@SESSION.lock_wait_timeout, @@SESSION.innodb_lock_wait_timeout"
  const sql = `SELECT ${limits}, @@SESSION.sql_mode`
  return [...((await connection.execute(sql, [])).rows[0] ?? [])]
}

function dataOf({ server, catalog }: Subject): DataService {
  return server.version.isMariaDb ? createMariadbData(catalog) : createMysqlData(catalog)
}

/** A table as the forms receive it, read from the server each time. */
async function read(subject: Subject, { schema, name }: RelationRef): Promise<TableParts> {
  const { catalog, connection } = subject
  const { relations, foreignKeys } = await catalog.refresh(connection)
  const isTable = (one: RelationRef) => one.schema === schema && one.name === name
  const relation = relations.find((one) => one.schema === schema && one.name === name)
  if (relation === undefined) {
    throw new Error(`There is no ${name}.`)
  }
  return {
    relation,
    detail: await catalog.detail(connection, { schema, name }),
    foreignKeys: foreignKeys.filter(({ from, to }) => isTable(from) || isTable(to)),
  }
}

/** Writes the plan of a change, and runs nothing. It always has one statement. */
async function planOf(subject: Subject, change: StructureChange): Promise<StructurePlan> {
  const table = change.kind === "create-table" ? null : await read(subject, change.relation)
  const rules = subject.engine.structure
  if (rules === null) {
    throw new Error("This engine has no forms.")
  }
  const plan = await rules.plan(subject.connection, change, table)
  same(
    plan.statements.map(({ changes }) => changes),
    [true],
  )
  return plan
}

/** Makes a change that must work, and gives its plan. */
async function make(subject: Subject, change: StructureChange): Promise<StructurePlan> {
  const plan = await planOf(subject, change)
  const result = await dataOf(subject).changeStructure(subject.connection, plan)
  assert.ok(result.ok, result.ok ? "" : result.message)
  assert.equal(result.warning, null)
  return plan
}

/** Tries a change that the server must refuse, and checks that the session is as it was. */
async function failureOf(subject: Subject, change: StructureChange): Promise<StructureFailure> {
  const plan = await planOf(subject, change)
  const result = await dataOf(subject).changeStructure(subject.connection, plan)
  if (result.ok) {
    throw new Error("The table was changed.")
  }
  same([result.kept, subject.connection.transactionState], [0, "idle"])
  same(await settingsOf(subject), [wait, wait, mode])
  return result
}

/** A change that the engine must refuse before anything runs. */
async function refusalOf(subject: Subject, change: StructureChange): Promise<string> {
  const error = await errorOf(planOf(subject, change))
  assert.ok(error instanceof RefusedError, String(error))
  return error.message
}

/** A column on one line. */
function told(column: Column | undefined): string {
  if (column === undefined) {
    return "none"
  }
  const { name, typeName, nullable, defaultValue, identity, generated } = column
  const words = [name, typeName, nullable ? "null" : "not null"]
  if (defaultValue !== null) words.push(`default ${defaultValue}`)
  if (identity !== null) words.push("numbered")
  if (generated) words.push("computed")
  return words.join(" ")
}

const columnOf = ({ relation }: TableParts, name: string) =>
  told(relation.columns.find((one) => one.name === name))
const indexesOf = ({ detail }: TableParts) => detail.indexes.map(({ name }) => name).sort()
const checksOf = ({ detail }: TableParts) => detail.checks.map(({ name }) => name).sort()

/** What the catalog does not show of a column. */
async function keptOf({ connection }: Subject, column: string): Promise<(string | null)[]> {
  const { rows } = await connection.execute(
    `SELECT collation_name, column_comment, LOWER(extra) LIKE '%on update current_timestamp%'
     FROM information_schema.columns
     WHERE table_schema = 'shop' AND table_name = 'notes' AND column_name = '${column}'`,
    [],
  )
  return [...(rows[0] ?? [])]
}

function newColumn(
  name: string,
  type: string,
  nullable = true,
  defaultValue: string | null = null,
  identity: NewColumn["identity"] = null,
  expression: string | null = null,
): NewColumn {
  return { name, type, nullable, defaultValue, identity, expression }
}

const add = (column: NewColumn): StructureChange => ({
  kind: "add-column",
  relation: notes,
  column,
})

function change(
  column: string,
  name: string | null,
  type: string | null,
  nullable: boolean | null = null,
  defaultValue: ColumnEdits["defaultValue"] = null,
): StructureChange {
  return {
    kind: "change-column",
    relation: notes,
    column,
    to: { name, type, convertWith: null, nullable, defaultValue },
  }
}

const drop = (column: string): StructureChange => ({ kind: "drop-column", relation: notes, column })

const constrain = (constraint: NewConstraint): StructureChange => ({
  kind: "add-constraint",
  relation: notes,
  constraint,
})

const index = (keys: NewIndex["keys"], unique = false): StructureChange => ({
  kind: "add-index",
  relation: notes,
  index: { name: null, unique, method: null, keys, condition: null },
})

const toOwners: NewConstraint = {
  kind: "foreign-key",
  name: null,
  columns: ["owner_id"],
  to: { schema: "shop", name: "owners" },
  referencedColumns: ["id"],
  onUpdate: "cascade",
  onDelete: "set-null",
}

test("a table is created with its constraints, renamed and dropped", async () => {
  await onServers(async (subject) => {
    const { connection } = subject
    const relation: RelationRef = { schema: "shop", name: "shipments" }
    await make(subject, {
      kind: "create-table",
      relation,
      columns: [
        newColumn("id", "bigint", false, null, "by-default"),
        newColumn("owner_id", "int", false),
        newColumn("carrier", "text", false, "'a;b'"),
        newColumn("code", "varchar(40)", true, "concat('a', 'b')"),
        newColumn("My Size", "decimal(10,2)", true, "1"),
        newColumn("double", "decimal(12,2)", true, null, null, "`My Size` * 2"),
        newColumn("seen", "timestamp"),
      ],
      constraints: [
        { kind: "primary-key", name: null, columns: ["id"] },
        { kind: "unique", name: null, columns: ["owner_id", "code"] },
        { kind: "check", name: null, condition: "`My Size` > 0" },
        {
          kind: "foreign-key",
          name: null,
          columns: ["owner_id"],
          to: { schema: "shop", name: "owners" },
          referencedColumns: ["id"],
          onUpdate: "restrict",
          onDelete: "cascade",
        },
      ],
    })
    const made = await read(subject, relation)
    const columns = made.relation.columns.map(told)
    same(columns.length, 7)
    same(
      [0, 1, 4, 5, 6].map((place) => columns[place] ?? ""),
      [
        "id bigint not null numbered",
        "owner_id int not null",
        `My Size decimal(10,2) null default 1.00`,
        "double decimal(12,2) null computed",
        "seen timestamp null",
      ],
    )
    assert.match(columns[2] ?? "", /^carrier text not null default .*a;b/)
    assert.match(columns[3] ?? "", /^code varchar\(40\) null default concat\(/)
    same(indexesOf(made), ["PRIMARY", "shipments_owner_id_code_key"])
    same(checksOf(made), ["shipments_My Size_check"])
    same(
      made.foreignKeys.map(({ name, onDelete }) => `${name} ${onDelete}`),
      ["shipments_owner_id_fkey cascade"],
    )
    await connection.query("INSERT INTO shop.shipments (owner_id) VALUES (1)")
    same(
      (await connection.execute("SELECT carrier, code, `double` FROM shop.shipments", [])).rows[0],
      ["a;b", "ab", "2.00"],
    )

    await make(subject, { kind: "rename-table", relation, name: "renamed" })
    const renamed: RelationRef = { schema: "shop", name: "renamed" }
    same((await read(subject, renamed)).relation.columns.length, 7)
    // The other table is needed, and says which key needs it.
    const needed = await failureOf(subject, {
      kind: "drop-table",
      relation: { schema: "shop", name: "owners" },
    })
    assert.match(needed.message, /foreign key constraint.* Nothing was changed\.$/)
    await make(subject, { kind: "drop-table", relation: renamed })
    const { relations } = await subject.catalog.refresh(connection)
    assert.ok(!relations.some(({ name }) => name === "renamed"))
  })
})

test("a column is added, with the key that a numbered one needs", async () => {
  await onServers(async (subject) => {
    await make(subject, add(newColumn("more", "int", false, "1 + 1")))
    assert.match(
      columnOf(await read(subject, notes), "more"),
      /^more int not null default .*1 \+ 1/,
    )
    same(await readValue(subject.connection, "SELECT SUM(more) FROM notes"), "4")

    await subject.connection.query(
      "CREATE TABLE renamed (a INT); INSERT INTO renamed VALUES (7), (8)",
    )
    const relation: RelationRef = { schema: "shop", name: "renamed" }
    await make(subject, {
      kind: "add-column",
      relation,
      column: newColumn("n", "int", false, null, "by-default"),
    })
    const made = await read(subject, relation)
    same(
      [columnOf(made, "n"), indexesOf(made).join()],
      ["n int not null numbered", "renamed_n_key"],
    )
    same(await readValue(subject.connection, "SELECT SUM(n) FROM renamed"), "3")
  })
})

test("a column that changes keeps its comment, its collation and ON UPDATE", async () => {
  await onServers(async (subject) => {
    await make(subject, change("label", null, "varchar(40)"))
    same(await keptOf(subject, "label"), ["latin1_bin", "it's, (a)", "0"])
    same(columnOf(await read(subject, notes), "label"), "label varchar(40) null default 'a, b'")
    // A text cannot be in an index without a length.
    await make(subject, { kind: "drop-index", relation: notes, name: "label_size" })
    await make(subject, change("label", "title", "text", false, { sql: "'c'" }))
    same(await keptOf(subject, "title"), ["latin1_bin", "it's, (a)", "0"])
    assert.match(
      columnOf(await read(subject, notes), "title"),
      /^title text not null default (?:_utf8mb4)?'c'$/,
    )
    same(await readValue(subject.connection, "SELECT title FROM notes WHERE id = 2"), "é")

    await make(subject, change("changed", null, "timestamp"))
    same(await keptOf(subject, "changed"), [null, "when", "1"])
    await make(subject, change("changed", "moved", null))
    same(await keptOf(subject, "moved"), [null, "when", "1"])
    // The key of the table goes on with its numbers.
    await make(subject, change("id", null, "bigint"))
    same(columnOf(await read(subject, notes), "id"), "id bigint not null numbered")
  })
})

test("JSON keeps its check with its name, and loses it with its type", async () => {
  await onServers(async (subject) => {
    await make(subject, change("doc", "document", null, null, { sql: "'[]'" }))
    assert.match(columnOf(await read(subject, notes), "document"), /^document json null default /)
    await make(subject, change("document", "body", null))
    assert.match(columnOf(await read(subject, notes), "body"), /^body json null default /)
    await make(subject, change("body", null, "text"))
    assert.match(columnOf(await read(subject, notes), "body"), /^body text null default /)
    await subject.connection.query("UPDATE notes SET body = 'not JSON' WHERE id = 1")
  })
})

test("a text that is too long is refused by a server that is not strict", async () => {
  await onServers(async (subject) => {
    const { connection } = subject
    const { message, statement } = await failureOf(subject, change("label", null, "varchar(4)"))
    assert.match(message, /Data (?:too long|truncated) for column 'label'.* Nothing was changed\.$/)
    same(statement, 0)
    const isNull = await failureOf(subject, change("changed", null, null, false))
    assert.match(isNull.message, / Nothing was changed\.$/)
    same(await readValue(connection, "SELECT label FROM notes WHERE id = 1"), "abcdef")

    // Without the plan, this server cuts it.
    await connection.query("ALTER TABLE notes MODIFY COLUMN label VARCHAR(4)")
    same(await readValue(connection, "SELECT label FROM notes WHERE id = 1"), "abcd")
  })
})

test("a table that MyISAM stores is as strict, with the usual mode of the servers too", async () => {
  await onServers(async (subject) => {
    const { connection } = subject
    await connection.query(`
      CREATE TABLE renamed (a VARCHAR(20)) ENGINE = MyISAM;
      INSERT INTO renamed VALUES ('abc'), ('abcdef');
    `)
    const relation: RelationRef = { schema: "shop", name: "renamed" }
    const edits: StructureChange = {
      kind: "change-column",
      relation,
      column: "a",
      to: { name: null, type: "varchar(3)", convertWith: null, nullable: null, defaultValue: null },
    }
    await failureOf(subject, edits)
    await connection.query("SET SESSION sql_mode = 'STRICT_TRANS_TABLES'")
    const plan = await planOf(subject, edits)
    same(plan.before, ["SET SESSION lock_wait_timeout = 5"])
    const result = await dataOf(subject).changeStructure(connection, plan)
    assert.equal(result.ok, false)
    same(await readValue(connection, "SELECT MAX(a) FROM renamed"), "abcdef")
    await connection.query(`SET SESSION sql_mode = '${mode}'`)
  })
})

test("a column is not changed when somebody else did it since the form was opened", async () => {
  await onServers(async (subject) => {
    const { connection } = subject
    const plan = await planOf(subject, change("size", null, "int"))
    // A new row moves the next number of the table, which is not a change of the column.
    await connection.query("INSERT INTO notes (size) VALUES (3)")
    await connection.query("ALTER TABLE notes MODIFY COLUMN size DECIMAL(10,2) COMMENT 'kept'")
    const result = await dataOf(subject).changeStructure(connection, plan)
    assert.ok(!result.ok)
    assert.match(result.message, /^The table was changed by someone else since it was read\./)
    same((await keptOf(subject, "size"))[1], "kept")

    const again = await planOf(subject, change("size", null, "int"))
    await connection.query("INSERT INTO notes (size) VALUES (4)")
    assert.ok((await dataOf(subject).changeStructure(connection, again)).ok)
    same((await keptOf(subject, "size"))[1], "kept")
  })
})

test("a column of an index of two is not dropped, and its own index goes with it", async () => {
  await onServers(async (subject) => {
    same(
      await refusalOf(subject, drop("size")),
      "Drop the index label_size first: it has the column size and others.",
    )
    await make(subject, { kind: "drop-index", relation: notes, name: "label_size" })
    await make(subject, constrain({ kind: "check", name: "small", condition: "size < 1000" }))
    const { losses } = await make(subject, drop("size"))
    same(losses.slice(1), ["The check small goes with it."])
    const { losses: others } = await make(subject, drop("owner_id"))
    same(others.slice(1), ["The index one_owner goes with it."])
    const left = await read(subject, notes)
    same([indexesOf(left).join(), checksOf(left).join()], ["PRIMARY", ""])
  })
})

test("a table whose name only differs by its case is another one", async () => {
  await onServers(async (subject) => {
    await subject.connection.query(
      "CREATE TABLE Notes (id INT PRIMARY KEY, size INT, other INT, KEY pair (size, other), KEY notes_size_idx (size))",
    )
    await make(subject, { kind: "drop-index", relation: notes, name: "label_size" })
    // The index of the other table neither refuses the drop, nor takes the name.
    const { statements } = await make(
      subject,
      index([{ kind: "column", text: "size", descending: false }]),
    )
    assert.match(statements[0]?.sql ?? "", /^CREATE INDEX notes_size_idx\n/)
    await make(subject, drop("size"))
    same((await read(subject, { schema: "shop", name: "Notes" })).relation.columns.length, 3)
  })
})

test("indexes and constraints are added and dropped", async () => {
  await onServers(async (subject) => {
    const { connection, server } = subject
    const before = indexesOf(await read(subject, notes))
    await make(
      subject,
      index(
        [
          { kind: "column", text: "size", descending: true },
          { kind: "column", text: "id", descending: false },
        ],
        true,
      ),
    )
    const expression = index([{ kind: "expression", text: "lower(label)", descending: true }])
    if (server.version.isMariaDb) {
      same(await refusalOf(subject, expression), "MariaDB has no index on an expression.")
    } else {
      await make(subject, expression)
      await make(subject, { kind: "drop-index", relation: notes, name: "notes_lower_idx" })
    }
    const made = (await read(subject, notes)).detail.indexes.find(
      ({ name }) => name === "notes_size_id_idx",
    )
    same([made?.unique ?? false, (made?.keys ?? []).join()], [true, "size DESC,id"])

    await make(subject, constrain({ kind: "check", name: null, condition: "size > 0" }))
    await make(subject, constrain({ kind: "unique", name: null, columns: ["changed"] }))
    await make(subject, constrain(toOwners))
    const after = await read(subject, notes)
    same(checksOf(after), ["notes_size_check"])
    same(
      after.foreignKeys.map(({ name, onUpdate, onDelete }) => `${name} ${onUpdate} ${onDelete}`),
      ["notes_owner_id_fkey cascade set-null"],
    )
    const broken = await failureOf(
      subject,
      constrain({ kind: "check", name: null, condition: "size > 1.7" }),
    )
    assert.match(broken.message, /notes_size_check1.* Nothing was changed\.$/)

    for (const [name, of] of [
      ["notes_owner_id_fkey", "foreign-key"],
      ["notes_size_check", "check"],
      ["notes_changed_key", "unique"],
      ["notes_size_id_idx", "unique"],
    ] as const) {
      await make(subject, { kind: "drop-constraint", relation: notes, name, of })
    }
    const last = await read(subject, notes)
    same([checksOf(last).length, last.foreignKeys.length], [0, 0])
    same(indexesOf(last), before)

    await connection.query("ALTER TABLE notes MODIFY COLUMN id INT NOT NULL")
    await make(subject, {
      kind: "drop-constraint",
      relation: notes,
      name: "PRIMARY",
      of: "primary-key",
    })
    await make(subject, constrain({ kind: "primary-key", name: null, columns: ["id"] }))
    same((await read(subject, notes)).relation.primaryKey?.columns.join(), "id")
  })
})

test("the check of a column is dropped as the one of a table", async () => {
  await onServers(async (subject) => {
    await subject.connection.query(
      "CREATE TABLE renamed (a INT NOT NULL DEFAULT 3 COMMENT 'kept' CHECK (a > 0))",
    )
    const relation: RelationRef = { schema: "shop", name: "renamed" }
    const [name = ""] = checksOf(await read(subject, relation))
    await make(subject, { kind: "drop-constraint", relation, name, of: "check" })
    const left = await read(subject, relation)
    same([checksOf(left).length, columnOf(left, "a")], [0, "a int not null default 3"])
    await subject.connection.query("INSERT INTO renamed VALUES (-1)")
  })
})

test("a table that another session reads is left after the limit", async () => {
  await onServers(async (subject) => {
    await withSubject(subject.server, async (other) => {
      await other.connection.query("START TRANSACTION; SELECT * FROM notes")
      const plan = await planOf(subject, change("label", null, "varchar(50)"))
      same(plan.before[0], "SET SESSION lock_wait_timeout = 5")
      const failure = await failureOf(subject, change("label", null, "varchar(50)"))
      same(
        [failure.error?.code ?? "", failure.message],
        ["1205", "shop.notes is used by another session. Nothing was changed: try again later."],
      )
      await other.connection.query("ROLLBACK")
    })
    same(columnOf(await read(subject, notes), "label"), "label varchar(20) null default 'a, b'")
  })
})

/** Makes a change that waits for one second at most in the server itself, and says how it ended. */
async function endOf(subject: Subject, change: StructureChange): Promise<string> {
  const { connection } = subject
  // A limit that is already shorter than ours is kept. That of InnoDB is longer: the plan limits it.
  await connection.query("SET SESSION lock_wait_timeout = 1")
  const result = await dataOf(subject).changeStructure(connection, await planOf(subject, change))
  await connection.query(`SET SESSION lock_wait_timeout = ${wait}`)
  return result.ok ? "changed" : result.message
}

test("the tables that a foreign key links are named when one of them is used", async () => {
  const owners: RelationRef = { schema: "shop", name: "owners" }
  const wider: StructureChange = {
    kind: "add-column",
    relation: notes,
    column: newColumn("more", "int"),
  }
  const wideOwners: StructureChange = {
    kind: "add-column",
    relation: owners,
    column: newColumn("more", "int"),
  }
  const tryLater = "is used by another session. Nothing was changed: try again later."
  await onServers(async (subject) => {
    const { isMariaDb } = subject.server.version
    await withSubject(subject.server, async ({ connection: other }) => {
      const write = (table: string) =>
        other.query(`START TRANSACTION; INSERT INTO ${table} (id) VALUES (9)`)
      await write("owners")
      same(await endOf(subject, constrain(toOwners)), `shop.notes or shop.owners ${tryLater}`)
      await other.query("ROLLBACK")
      await make(subject, constrain(toOwners))

      // Only MariaDB needs the table that is referenced, and both need the one that references.
      await write("owners")
      same(
        await endOf(subject, wider),
        isMariaDb ? `shop.notes or shop.owners ${tryLater}` : "changed",
      )
      await other.query("ROLLBACK")
      await write("notes")
      same(await endOf(subject, wideOwners), `shop.owners or shop.notes ${tryLater}`)
      await other.query("ROLLBACK")
      same(await endOf(subject, wideOwners), "changed")
    })
  })
})
