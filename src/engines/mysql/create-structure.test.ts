// The SQL that MySQL and MariaDB write for each change of a table, and what they say before it runs, on
// each version that matters. `change-tables.int.test.ts` runs these changes on real servers.
import assert from "node:assert/strict"
import { beforeEach, describe, test } from "node:test"
import { createShopDatabase, FakeConnection } from "../../core/fakes/index.ts"
import {
  type Column,
  type ColumnEdits,
  cancelledError,
  type ForeignKey,
  isCancelled,
  type NewColumn,
  type NewConstraint,
  type NewIndex,
  RefusedError,
  type RelationRef,
  type ResultSet,
  type Row,
  type ServerInfo,
  type StructureChange,
  type StructureOffers,
  type StructurePlan,
  type StructureRules,
  type TableParts,
} from "../../core/index.ts"
import { mariadbStructure } from "../mariadb/structure.ts"
import { mysqlStructure } from "./structure.ts"
import { typeNumberOf } from "./type-numbers.ts"

const mysqlTable = `CREATE TABLE \`notes\` (
  \`id\` int NOT NULL AUTO_INCREMENT,
  \`label\` varchar(20) CHARACTER SET latin1 COLLATE latin1_bin DEFAULT 'a, b' COMMENT 'it''s, (a)',
  \`size\` decimal(10,2) NOT NULL DEFAULT '0.00',
  \`at\` datetime(3) DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3) COMMENT 'when',
  \`kind\` enum('a','b') DEFAULT NULL,
  \`doc\` json DEFAULT NULL,
  PRIMARY KEY (\`id\`),
  CONSTRAINT \`size_ck\` CHECK ((\`size\` >= 0))
) ENGINE=InnoDB AUTO_INCREMENT=12 DEFAULT CHARSET=utf8mb4`

const mariadbTable = `CREATE TABLE \`notes\` (
  \`id\` int(11) NOT NULL AUTO_INCREMENT,
  \`label\` varchar(20) CHARACTER SET latin1 COLLATE latin1_bin DEFAULT 'a, b' COMMENT 'it''s, (a)',
  \`size\` decimal(10,2) NOT NULL DEFAULT 0.00 CHECK (\`size\` >= 0),
  \`at\` datetime(3) DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3) COMMENT 'when',
  \`kind\` enum('a','b') DEFAULT NULL,
  \`doc\` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL COMMENT 'd' CHECK (json_valid(\`doc\`)),
  PRIMARY KEY (\`id\`),
  CONSTRAINT \`positive\` CHECK (\`id\` > 0)
) ENGINE=InnoDB AUTO_INCREMENT=12 DEFAULT CHARSET=utf8mb4`

const usualMode = "STRICT_TRANS_TABLES,NO_ENGINE_SUBSTITUTION"

/** A server that only knows what the plans ask. */
class AskedConnection extends FakeConnection {
  override server: ServerInfo = { version: "8.4.0", versionNumber: 80_400, encrypted: false }
  createTable = mysqlTable
  wait = "31536000"
  mode = usualMode
  /** The names that are taken. */
  taken: readonly string[] = []
  /** The name of an index and the column of each of its parts. */
  indexes: readonly Row[] = [["PRIMARY", "id"]]
  asked: string[] = []
  problem: Error | null = null

  override async execute(sql: string): Promise<ResultSet> {
    if (this.problem !== null) {
      throw this.problem
    }
    this.asked.push(sql)
    const rows = this.#answer(sql)
    return { fields: [], rows, command: "SELECT", rowCount: rows.length, notices: [] }
  }

  #answer(sql: string): readonly Row[] {
    if (sql.includes("@@SESSION")) {
      const values: Record<string, string> = {
        sql_mode: this.mode,
        lock_wait_timeout: this.wait,
        innodb_lock_wait_timeout: "50",
      }
      return [[...sql.matchAll(/@@SESSION\.(\w+)/g)].map(([, name = ""]) => values[name] ?? null)]
    }
    if (sql.startsWith("SHOW CREATE TABLE")) {
      return [["notes", this.createTable]]
    }
    if (sql.includes("JSON_ARRAY")) {
      return [["[facts]"]]
    }
    if (sql.includes("table_constraints")) {
      return this.taken.map((name) => [name])
    }
    assert.match(sql, /information_schema\.statistics/)
    return this.indexes
  }
}

const relation: RelationRef = { schema: "shop", name: "notes" }
const owners: RelationRef = { schema: "shop", name: "owners" }

function known(name: string, typeName: string): Column {
  return {
    number: 1,
    name,
    typeOid: typeNumberOf(typeName) ?? 0,
    typeName,
    nullable: true,
    defaultValue: null,
    identity: null,
    generated: false,
  }
}

const notes: TableParts = {
  relation: {
    oid: 1,
    kind: "table",
    estimatedRows: 1_000_000,
    columns: [
      known("id", "int"),
      known("label", "varchar(20)"),
      known("size", "decimal(10,2)"),
      known("at", "datetime(3)"),
      known("kind", "enum('a','b')"),
      known("doc", "json"),
    ],
    primaryKey: { name: "PRIMARY", columns: ["id"] },
    uniqueKeys: [],
    rowSecurity: { enabled: false, forced: false, policies: [] },
    schema: "shop",
    name: "notes",
    withoutRollback: null,
  },
  detail: {
    indexes: [],
    checks: [
      { name: "size_ck", definition: "CHECK (`size` >= 0)" },
      { name: "both_ck", definition: "CHECK (size > id)" },
    ],
    triggers: [],
  },
  foreignKeys: [],
}

const myisam: TableParts = { ...notes, relation: { ...notes.relation, withoutRollback: "MyISAM" } }

let connection: AskedConnection
let structure: StructureRules

function connect(isMariaDb: boolean, versionNumber: number): void {
  connection = new AskedConnection(createShopDatabase(), {
    host: "localhost",
    port: 3306,
    database: "shop",
    user: "ada",
    sslMode: "prefer",
    sslRootCert: null,
    readOnly: false,
  })
  connection.server = { version: "", versionNumber, encrypted: false }
  connection.createTable = isMariaDb ? mariadbTable : mysqlTable
  structure = isMariaDb ? mariadbStructure : mysqlStructure
}

const useMysql = (versionNumber = 80_400) => connect(false, versionNumber)
const useMariadb = (versionNumber = 110_800) => connect(true, versionNumber)

beforeEach(() => useMysql())

const planOf = (change: StructureChange, table: TableParts | null = notes) =>
  structure.plan(connection, change, table)

/** The only statement of a change. */
async function sqlOf(change: StructureChange): Promise<string> {
  const { statements, transaction, check } = await planOf(change)
  assert.equal(statements.length, 1)
  assert.equal(statements[0]?.changes, true)
  assert.equal(transaction, false)
  assert.equal(check, null)
  return statements[0]?.sql ?? ""
}

/** What follows `ALTER TABLE shop.notes`. */
async function partOf(change: StructureChange): Promise<string> {
  const sql = await sqlOf(change)
  const start = "ALTER TABLE shop.notes\n  "
  assert.ok(sql.startsWith(start), sql)
  return sql.slice(start.length)
}

async function refusalOf(change: StructureChange, table = notes): Promise<string> {
  let message = ""
  await assert.rejects(planOf(change, table), (error) => {
    assert.ok(error instanceof RefusedError, String(error))
    message = error.message
    return true
  })
  return message
}

function column(name: string, type: string, changes: Partial<NewColumn> = {}): NewColumn {
  return {
    name,
    type,
    nullable: true,
    defaultValue: null,
    identity: null,
    expression: null,
    ...changes,
  }
}

const add = (added: NewColumn): StructureChange => ({ kind: "add-column", relation, column: added })

const change = (name: string, to: Partial<ColumnEdits>): StructureChange => ({
  kind: "change-column",
  relation,
  column: name,
  to: { name: null, type: null, convertWith: null, nullable: null, defaultValue: null, ...to },
})

const drop = (name: string): StructureChange => ({ kind: "drop-column", relation, column: name })

const index = (changes: Partial<NewIndex> = {}): StructureChange => ({
  kind: "add-index",
  relation,
  index: {
    name: null,
    unique: false,
    method: null,
    keys: [{ kind: "column", text: "label", descending: false }],
    condition: null,
    ...changes,
  },
})

const onExpression = index({
  keys: [{ kind: "expression", text: "lower(label)", descending: true }],
})

const constrain = (constraint: NewConstraint): StructureChange => ({
  kind: "add-constraint",
  relation,
  constraint,
})

const positive: NewConstraint = { kind: "check", name: null, condition: "size > 0" }

const toOwners: NewConstraint = {
  kind: "foreign-key",
  name: null,
  columns: ["id"],
  to: owners,
  referencedColumns: ["id"],
  onUpdate: "no-action",
  onDelete: "set-null",
}

const dropConstraint = (
  name: string,
  of: "primary-key" | "unique" | "check" | "foreign-key",
): StructureChange => ({ kind: "drop-constraint", relation, name, of })

describe("the settings of a change", () => {
  const settingsOf = ({ before, after }: StructurePlan) => ({ before, after })

  test("limit the wait for the table, and are put back", async () => {
    assert.deepEqual(settingsOf(await planOf(drop("label"))), {
      before: ["SET SESSION lock_wait_timeout = 5"],
      after: ["SET SESSION lock_wait_timeout = 31536000"],
    })
  })

  test("limit the wait of InnoDB too when MariaDB has tables that reference this one", async () => {
    const key: ForeignKey = {
      name: "pages_note_fkey",
      from: { schema: "shop", name: "pages" },
      columns: ["note"],
      to: relation,
      referencedColumns: ["id"],
      onUpdate: "no-action",
      onDelete: "no-action",
    }
    const referenced: TableParts = { ...notes, foreignKeys: [key] }
    const itself: TableParts = { ...notes, foreignKeys: [{ ...key, from: relation }] }
    const wait = "SET SESSION lock_wait_timeout = 5"
    assert.deepEqual((await planOf(drop("size"), referenced)).before, [wait])
    useMariadb()
    assert.deepEqual((await planOf(drop("label"), itself)).before, [wait])
    assert.deepEqual(settingsOf(await planOf(drop("label"), referenced)), {
      before: [wait, "SET SESSION innodb_lock_wait_timeout = 5"],
      after: [
        "SET SESSION lock_wait_timeout = 31536000",
        "SET SESSION innodb_lock_wait_timeout = 50",
      ],
    })
  })

  test("leave a shorter wait as it is", async () => {
    connection.wait = "2"
    assert.deepEqual(settingsOf(await planOf(drop("label"))), { before: [], after: [] })
  })

  test("make a server strict when it is not", async () => {
    connection.wait = "1"
    for (const [mode, strict] of [
      ["", "STRICT_ALL_TABLES"],
      ["NO_ENGINE_SUBSTITUTION", "NO_ENGINE_SUBSTITUTION,STRICT_ALL_TABLES"],
    ]) {
      connection.mode = mode ?? ""
      for (const one of [
        change("label", { type: "char(3)" }),
        change("label", { nullable: false }),
        add(column("more", "int")),
        index(),
        constrain(positive),
      ]) {
        assert.deepEqual(settingsOf(await planOf(one)), {
          before: [`SET SESSION sql_mode = '${strict}'`],
          after: [`SET SESSION sql_mode = '${mode}'`],
        })
      }
      // Nothing is written by these.
      for (const one of [drop("label"), change("label", { name: "title" })]) {
        assert.deepEqual(settingsOf(await planOf(one)), { before: [], after: [] })
      }
    }
  })
})

test("a plan can be cancelled while it asks the server", async () => {
  connection.problem = cancelledError()
  await assert.rejects(planOf(drop("label")), isCancelled)
})

describe("the SQL of a table", () => {
  const create = (
    columns: readonly NewColumn[],
    constraints: readonly NewConstraint[],
  ): StructureChange => ({ kind: "create-table", relation, columns, constraints })

  test("create-table", async () => {
    const columns = [
      column("id", "bigint", { nullable: false, identity: "by-default" }),
      column("owner id", " bigint ", { nullable: false }),
      column("carrier", "text", { nullable: false, defaultValue: "'post'" }),
      column("size", "int"),
      column("double", "int", { expression: "size * 2" }),
    ]
    const constraints: NewConstraint[] = [
      { kind: "primary-key", name: null, columns: ["id"] },
      { kind: "unique", name: null, columns: ["owner id", "size"] },
      positive,
      { ...toOwners, columns: ["owner id"], onUpdate: "restrict" },
    ]
    assert.equal(
      await sqlOf(create(columns, constraints)),
      `CREATE TABLE shop.notes (
  id bigint NOT NULL AUTO_INCREMENT,
  \`owner id\` bigint NOT NULL,
  carrier text NOT NULL DEFAULT ('post'),
  size int NULL,
  \`double\` int GENERATED ALWAYS AS (size * 2) STORED,
  PRIMARY KEY (id),
  CONSTRAINT \`notes_owner id_size_key\` UNIQUE (\`owner id\`, size),
  CONSTRAINT notes_size_check CHECK (size > 0),
  CONSTRAINT \`notes_owner id_fkey\` FOREIGN KEY (\`owner id\`) REFERENCES shop.owners (id) ON UPDATE RESTRICT ON DELETE SET NULL
)`,
    )
  })

  test("a column that is numbered and that no key starts with gets one", async () => {
    const numbered = column("n", "int", { nullable: false, identity: "by-default" })
    assert.equal(
      await sqlOf(create([numbered], [])),
      "CREATE TABLE shop.notes (\n  n int NOT NULL AUTO_INCREMENT,\n  CONSTRAINT notes_n_key UNIQUE (n)\n)",
    )
    const plan = await planOf(add(numbered))
    assert.equal(
      plan.statements[0]?.sql,
      "ALTER TABLE shop.notes\n  ADD COLUMN n int NOT NULL AUTO_INCREMENT,\n  ADD CONSTRAINT notes_n_key UNIQUE (n)",
    )
    assert.deepEqual(plan.warnings, [
      "Nobody can write in shop.notes while its rows are written again.",
    ])
  })

  test("rename-table keeps the table in its schema, and says what does not follow", async () => {
    const one: StructureChange = { kind: "rename-table", relation, name: "my notes" }
    assert.equal(await partOf(one), "RENAME TO shop.`my notes`")
    assert.deepEqual((await planOf(one)).warnings, [
      "Views, triggers and programs that use the name notes have to be changed.",
    ])
  })

  test("drop-table says how many rows go", async () => {
    const one: StructureChange = { kind: "drop-table", relation }
    assert.equal(await sqlOf(one), "DROP TABLE shop.notes")
    for (const [count, rows] of [
      [null, "all its rows"],
      [1, "about 1 row"],
      [12, "about 12 rows"],
      [1500, "about 1.5k rows"],
      [999_500, "about 1.0M rows"],
    ] as const) {
      const table = { ...notes, relation: { ...notes.relation, estimatedRows: count } }
      assert.deepEqual((await planOf(one, table)).losses, [
        `The table shop.notes is dropped, with ${rows}.`,
      ])
    }
  })
})

describe("the SQL of a new column", () => {
  test("a default that is an expression is between parentheses", async () => {
    for (const [type, typedDefault, written] of [
      ["int", "1", "1"],
      ["int", "-1.5", "-1.5"],
      ["int", "TRUE", "TRUE"],
      ["int", "1 + 1", "(1 + 1)"],
      ["int", "(1) + (2)", "((1) + (2))"],
      ["int", "(1 + 1)", "(1 + 1)"],
      ["bit(3)", "b'101'", "b'101'"],
      ["varchar(9)", "'a (b'", "'a (b'"],
      ["varchar(9)", "uuid()", "(uuid())"],
      ["varchar(9)", "NULL", "NULL"],
      ["datetime", "now()", "now()"],
      ["datetime(3)", "CURRENT_TIMESTAMP(3)", "CURRENT_TIMESTAMP(3)"],
      ["date", "current_date", "(current_date)"],
      ["text", "'a'", "('a')"],
      ["json", "'[]'", "('[]')"],
      ["mediumtext", "null", "null"],
    ] as const) {
      const sql = await partOf(add(column("c", type, { defaultValue: typedDefault })))
      assert.equal(sql, `ADD COLUMN c ${type} NULL DEFAULT ${written}`)
    }
    // MariaDB takes a literal for a text.
    useMariadb()
    assert.equal(
      await partOf(add(column("c", "text", { defaultValue: "'a'" }))),
      "ADD COLUMN c text NULL DEFAULT 'a'",
    )
  })

  test("a computed column can refuse NULL with MySQL only", async () => {
    const one = add(column("c", "int", { nullable: false, expression: "id + 1" }))
    assert.equal(await partOf(one), "ADD COLUMN c int GENERATED ALWAYS AS (id + 1) STORED NOT NULL")
    useMariadb()
    assert.equal(
      await refusalOf(one),
      "A computed column of MariaDB cannot be NOT NULL. Let c be NULL.",
    )
  })

  test("what is typed stays in its place", async () => {
    for (const [one, what] of [
      [column("c", "int, DROP COLUMN id"), /^Check the type of c\. A comma adds another part/],
      [column("c", "int", { defaultValue: "1; DROP TABLE a" }), /^Check the default of c\. A semi/],
      [column("c", "int", { expression: "1) -- a" }), /^Check the expression of c\. A \) closes/],
      [column("c", "int /*!50001 NULL */"), /^Check the type of c\. The server runs what is in/],
      [column("c", ""), /^Check the type of c\. This SQL is empty/],
    ] as const) {
      assert.match(await refusalOf(add(one)), what)
    }
  })

  test("a table that InnoDB does not store is closed to writes", async () => {
    assert.deepEqual((await planOf(add(column("c", "int")))).warnings, [])
    assert.deepEqual((await planOf(add(column("c", "int")), myisam)).warnings, [
      "Nobody can write in shop.notes while its rows are written again.",
    ])
  })
})

describe("the SQL of a column that changes", () => {
  test("keeps the comment, the collation and ON UPDATE", async () => {
    assert.equal(
      await partOf(change("label", { type: "varchar(40)" })),
      "MODIFY COLUMN `label` varchar(40) CHARACTER SET latin1 COLLATE latin1_bin DEFAULT 'a, b' COMMENT 'it''s, (a)'",
    )
    assert.equal(
      await partOf(change("at", { type: "timestamp(3)", nullable: false })),
      "MODIFY COLUMN `at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3) COMMENT 'when'",
    )
  })

  test("leaves the collation out when the type is no text, or has its own", async () => {
    assert.equal(
      await partOf(change("label", { type: "int", defaultValue: { sql: null } })),
      "MODIFY COLUMN `label` int COMMENT 'it''s, (a)'",
    )
    assert.equal(
      await partOf(change("label", { type: "varchar(9) COLLATE utf8mb4_bin" })),
      "MODIFY COLUMN `label` varchar(9) COLLATE utf8mb4_bin DEFAULT 'a, b' COMMENT 'it''s, (a)'",
    )
    // These words are labels here.
    assert.match(
      await partOf(change("label", { type: "enum('collate','a, b')" })),
      /^MODIFY COLUMN `label` enum\('collate','a, b'\) CHARACTER SET latin1 COLLATE latin1_bin /,
    )
  })

  test("writes the default as the new type takes it", async () => {
    assert.match(await partOf(change("label", { type: "text" })), / DEFAULT \('a, b'\) COMMENT /)
    assert.match(
      await partOf(change("label", { defaultValue: { sql: "upper('a')" } })),
      / DEFAULT \(upper\('a'\)\) COMMENT /,
    )
    assert.match(await partOf(change("kind", { type: "text" })), / text DEFAULT NULL$/)
  })

  test("says who must not have changed it", async () => {
    const { unchanged } = await planOf(change("label", { nullable: false }))
    assert.equal(unchanged?.text, "[facts]")
    assert.match(unchanged?.sql ?? "", /^SELECT JSON_ARRAY\(column_type, /)
    // The number of the next row moves all the time.
    assert.doesNotMatch(unchanged?.sql ?? "", /SHOW CREATE/)
  })

  test("only its name is written when nothing else changes, where the server can", async () => {
    const one = change("label", { name: "my label" })
    const whole =
      "CHANGE COLUMN label `my label` varchar(20) CHARACTER SET latin1 COLLATE latin1_bin DEFAULT 'a, b' COMMENT 'it''s, (a)'"
    for (const [prepare, part] of [
      [() => useMysql(80_003), "RENAME COLUMN label TO `my label`"],
      [() => useMysql(50_744), whole],
      [() => useMariadb(100_502), "RENAME COLUMN label TO `my label`"],
      [() => useMariadb(100_411), whole],
    ] as const) {
      prepare()
      assert.equal(await partOf(one), part)
    }
    assert.deepEqual((await planOf(one)).warnings, [
      "Views, triggers and programs that use the name label have to be changed.",
    ])
  })

  test("the check of a column of MariaDB follows its name", async () => {
    useMariadb()
    assert.equal(
      await partOf(change("size", { name: "weight", type: "decimal(12,2)" })),
      "CHANGE COLUMN size weight decimal(12,2) NOT NULL DEFAULT 0.00 CHECK (weight >= 0)",
    )
  })

  test("JSON of MariaDB loses its check with its type", async () => {
    useMariadb()
    assert.equal(
      await partOf(change("doc", { type: "text" })),
      "MODIFY COLUMN `doc` text DEFAULT NULL COMMENT 'd'",
    )
    // It is a part of the type, and stays with it.
    assert.match(
      await partOf(change("doc", { nullable: false })),
      /^MODIFY COLUMN `doc` longtext .* NOT NULL COMMENT 'd' CHECK \(json_valid\(`doc`\)\)$/,
    )
    // Another check is not.
    assert.match(await partOf(change("size", { type: "int" })), / CHECK \(`size` >= 0\)$/)
  })

  test("says what the values lose", async () => {
    const said = async (name: string, type: string, old: string | null = null) => {
      const columns = notes.relation.columns.map((one) =>
        one.name === name && old !== null ? known(name, old) : one,
      )
      const table = { ...notes, relation: { ...notes.relation, columns } }
      const { losses, warnings } = await planOf(change(name, { type }), table)
      assert.equal(warnings[0], "Nobody can write in shop.notes while its rows are converted.")
      return [...losses, ...warnings.slice(1)]
    }
    const rounded = ["Numbers can be rounded."]
    assert.deepEqual(await said("size", "int"), rounded)
    assert.deepEqual(await said("size", "decimal(10,1)"), rounded)
    assert.deepEqual(await said("size", "decimal(12,2)"), [])
    assert.deepEqual(await said("size", "varchar(20)"), [])
    assert.deepEqual(await said("size", "double"), rounded)
    assert.deepEqual(await said("size", "float", "double"), rounded)
    assert.deepEqual(await said("size", "double", "float"), [])
    assert.deepEqual(await said("size", "bigint", "int"), [])
    assert.deepEqual(await said("size", "double", "int"), [])
    assert.deepEqual(await said("size", "double", "bigint"), rounded)
    assert.deepEqual(await said("kind", "int"), [
      "The labels of kind are replaced by their numbers.",
    ])
    assert.deepEqual(await said("at", "date"), ["The time of day is removed from at."])
    assert.deepEqual(await said("at", "time(3)"), ["The day is removed from at."])
    assert.deepEqual(await said("at", "datetime"), ["Fractions of a second can be rounded or cut."])
    assert.deepEqual(await said("at", "timestamp(3)"), [
      "Times are converted with the time zone of this session.",
    ])
    assert.deepEqual(await said("label", "int"), rounded)
    useMariadb()
    assert.deepEqual(await said("label", "int"), [])
  })

  test("is refused when nothing changes, when it is gone, and for a conversion", async () => {
    assert.match(await refusalOf(change("label", {})), /^Nothing changes in label\./)
    assert.equal(
      await refusalOf(change("gone", { type: "int" })),
      "shop.notes has no column gone. Read its structure again.",
    )
    assert.equal(
      await refusalOf(change("label", { type: "int", convertWith: "1" })),
      "MySQL converts the values in its own way.",
    )
    connection.createTable = "CREATE VIEW notes AS SELECT 1"
    assert.match(await refusalOf(change("label", { type: "int" })), /cannot be read\./)
  })
})

describe("a column that is dropped", () => {
  test("takes its own index and its own check with it", async () => {
    connection.indexes = [
      ["PRIMARY", "id"],
      ["size_idx", "size"],
      ["other", null],
    ]
    const { statements, losses, warnings } = await planOf(drop("size"))
    assert.equal(statements[0]?.sql, "ALTER TABLE shop.notes\n  DROP COLUMN size")
    assert.deepEqual(losses, [
      "The column size is dropped, with its value in about 1.0M rows.",
      "The index size_idx goes with it.",
      "The check size_ck goes with it.",
    ])
    assert.deepEqual(warnings, [
      "Views, triggers and programs that use the name size have to be changed.",
    ])
    assert.deepEqual((await planOf(drop("id"))).losses.slice(1), ["The primary key goes with it."])
  })

  test("is refused while an index has it with others", async () => {
    connection.indexes = [
      ["PRIMARY", "id"],
      ["PRIMARY", "size"],
      ["size_kind", "size"],
      ["size_kind", "kind"],
      ["size_lower", "label"],
      ["size_lower", null],
    ]
    assert.equal(
      await refusalOf(drop("kind")),
      "Drop the index size_kind first: it has the column kind and others.",
    )
    assert.equal(
      await refusalOf(drop("size")),
      "Drop the primary key and the index size_kind first: they have the column size and others.",
    )
    // An expression is another part too.
    assert.match(await refusalOf(drop("label")), /^Drop the index size_lower first/)
  })
})

describe("the SQL of an index", () => {
  test("has its keys and the name that we chose", async () => {
    assert.equal(await sqlOf(index()), "CREATE INDEX notes_label_idx\n  ON shop.notes (label)")
    const keys: NewIndex["keys"] = [
      { kind: "column", text: "label", descending: true },
      { kind: "expression", text: "lower(label)", descending: false },
    ]
    assert.equal(
      await sqlOf(index({ unique: true, keys })),
      "CREATE UNIQUE INDEX notes_label_lower_idx\n  ON shop.notes (label DESC, (lower(label)))",
    )
    assert.equal(
      await sqlOf(index({ name: "my index" })),
      "CREATE INDEX `my index`\n  ON shop.notes (label)",
    )
  })

  test("drop-index", async () => {
    const one: StructureChange = { kind: "drop-index", relation, name: "by label" }
    assert.equal(await sqlOf(one), "DROP INDEX `by label`\n  ON shop.notes")
    assert.deepEqual((await planOf(one)).losses, ["The index by label is dropped."])
  })

  test("refuses what the server does not have", async () => {
    assert.equal(
      await refusalOf(index({ condition: "size > 0" })),
      "MySQL has no index on a part of the rows.",
    )
    assert.equal(
      await refusalOf(index({ method: "hash" })),
      "MySQL chooses the method of an index.",
    )
  })

  test("has an expression from MySQL 8.0.13 on, and never with MariaDB", async () => {
    useMysql(80_013)
    assert.match(await sqlOf(onExpression), /\(\(lower\(label\)\) DESC\)$/)
    useMysql(80_012)
    assert.equal(
      await refusalOf(onExpression),
      "An index on an expression needs MySQL 8.0.13 or later.",
    )
    useMariadb()
    assert.equal(await refusalOf(onExpression), "MariaDB has no index on an expression.")
  })

  test("says when the order of a key is ignored", async () => {
    const one = index({ keys: [{ kind: "column", text: "label", descending: true }] })
    const ignored = ["This version of the server ignores DESC in an index."]
    assert.deepEqual((await planOf(one)).warnings, [])
    useMysql(50_744)
    assert.deepEqual((await planOf(one)).warnings, ignored)
    assert.deepEqual((await planOf(index())).warnings, [])
    useMariadb(100_611)
    assert.deepEqual((await planOf(one)).warnings, ignored)
  })
})

describe("the SQL of a constraint", () => {
  test("is added with its name", async () => {
    assert.equal(
      await partOf(constrain({ kind: "primary-key", name: null, columns: ["id", "size"] })),
      "ADD PRIMARY KEY (id, size)",
    )
    assert.equal(
      await partOf(constrain({ kind: "unique", name: "one", columns: ["id"] })),
      "ADD CONSTRAINT one UNIQUE (id)",
    )
    assert.equal(
      await partOf(constrain(positive)),
      "ADD CONSTRAINT notes_size_check CHECK (size > 0)",
    )
    assert.equal(
      await partOf(constrain(toOwners)),
      "ADD CONSTRAINT notes_id_fkey FOREIGN KEY (id) REFERENCES shop.owners (id) ON DELETE SET NULL",
    )
  })

  test("is dropped in its own way", async () => {
    for (const [name, of, part, loss] of [
      ["PRIMARY", "primary-key", "DROP PRIMARY KEY", "The primary key is dropped, with its index."],
      ["u", "unique", "DROP INDEX u", "The unique constraint u is dropped, with its index."],
      ["f", "foreign-key", "DROP FOREIGN KEY f", "The foreign key f is dropped."],
      ["size_ck", "check", "DROP CONSTRAINT size_ck", "The check size_ck is dropped."],
    ] as const) {
      assert.equal(await partOf(dropConstraint(name, of)), part)
      assert.deepEqual((await planOf(dropConstraint(name, of))).losses, [loss])
    }
  })

  test("a check that MariaDB keeps in a column is dropped with its definition", async () => {
    useMariadb()
    assert.equal(await partOf(dropConstraint("positive", "check")), "DROP CONSTRAINT positive")
    const one = dropConstraint("size", "check")
    assert.equal(await partOf(one), "MODIFY COLUMN `size` decimal(10,2) NOT NULL DEFAULT 0.00")
    const { losses, unchanged } = await planOf(one)
    assert.deepEqual(losses, ["The check size is dropped."])
    assert.match(unchanged?.sql ?? "", /check_constraints/)
  })

  test("a check needs MySQL 8.0.19", async () => {
    const sentence =
      "A check needs MySQL 8.0.19 or later: an older one ignores it, or cannot drop it."
    useMysql(80_018)
    assert.equal(await refusalOf(constrain(positive)), sentence)
    assert.equal(await refusalOf(dropConstraint("size_ck", "check")), sentence)
    useMysql(80_019)
    assert.match(await partOf(constrain(positive)), /^ADD CONSTRAINT/)
    useMariadb(100_200)
    assert.match(await refusalOf(constrain(positive)), /^A check needs MariaDB 10\.3\.10/)
  })

  test("refuses what the server would forget without an error", async () => {
    assert.equal(
      await refusalOf(constrain({ kind: "primary-key", name: "mine", columns: ["id"] })),
      "MySQL calls every primary key PRIMARY. Leave its name empty.",
    )
    for (const key of [
      { ...toOwners, onDelete: "set-default" as const },
      { ...toOwners, onUpdate: "set-default" as const },
    ]) {
      assert.match(await refusalOf(constrain(key)), /^MySQL cannot set the default of a column/)
    }
    assert.equal(
      await refusalOf(constrain(toOwners), myisam),
      "shop.notes is stored by MyISAM, which ignores foreign keys. Change it to InnoDB first, in SQL.",
    )
    assert.match(
      await refusalOf(add(column("n", "int", { identity: "always" }))),
      /^MySQL always accepts a number of yours/,
    )
  })
})

describe("a name that we choose", () => {
  test("gets a number when it is taken, whatever its case", async () => {
    connection.taken = ["NOTES_LABEL_IDX", "notes_label_idx1"]
    assert.match(await sqlOf(index()), /^CREATE INDEX notes_label_idx2\n/)
    // Nothing is asked about a name that was typed: the server says that it is taken.
    connection.asked = []
    assert.match(await sqlOf(index({ name: "notes_label_idx" })), /^CREATE INDEX notes_label_idx\n/)
    assert.equal(connection.asked.filter((sql) => sql.includes("table_constraints")).length, 0)
  })

  test("is not given twice in a new table", async () => {
    const sql = await sqlOf({
      kind: "create-table",
      relation,
      columns: [column("id", "int"), column("size", "int")],
      constraints: [positive, { ...positive, condition: "size < 9" }, { ...positive, name: "c" }],
    })
    assert.deepEqual(
      [...sql.matchAll(/CONSTRAINT (\w+)/g)].map(([, name]) => name),
      ["notes_size_check", "notes_size_check1", "c"],
    )
  })

  test("is never longer than the server takes", async () => {
    const long = "c".repeat(60)
    const sql = await sqlOf(index({ keys: [{ kind: "column", text: long, descending: false }] }))
    const name = /INDEX (\w+)/.exec(sql)?.[1] ?? ""
    assert.equal(name.length, 64)
    assert.match(name, /^notes_c+_idx$/)
  })
})

describe("what the forms offer", () => {
  const offersOf = (versionNumber: number): StructureOffers =>
    structure.offers({ version: "", versionNumber, encrypted: false })
  const sentencesOf = (offers: StructureOffers, form: string) =>
    offers.missing.filter((one) => one.form === form).map(({ sentence }) => sentence)

  test("by MySQL", () => {
    const offers = offersOf(80_400)
    assert.deepEqual(offers.constraints, ["primary-key", "unique", "check", "foreign-key"])
    assert.deepEqual(offers.foreignKeyActions, ["no-action", "restrict", "cascade", "set-null"])
    assert.deepEqual(
      [offers.identities, offers.computedColumns, offers.conversions, offers.indexMethods],
      [["by-default"], true, false, []],
    )
    assert.deepEqual([offers.indexExpressions, offers.indexConditions], [true, false])
    assert.deepEqual(sentencesOf(offers, "index"), ["MySQL has no index on a part of the rows."])
    assert.deepEqual(sentencesOf(offers, "check"), [])
  })

  test("by an older MySQL", () => {
    assert.equal(offersOf(80_018).constraints.includes("check"), false)
    assert.equal(sentencesOf(offersOf(80_018), "check").length, 1)
    assert.equal(offersOf(80_019).constraints.includes("check"), true)
    assert.equal(offersOf(80_012).indexExpressions, false)
    assert.equal(sentencesOf(offersOf(80_012), "index").length, 2)
    assert.equal(offersOf(80_013).indexExpressions, true)
  })

  test("by MariaDB", () => {
    useMariadb()
    const offers = offersOf(110_800)
    assert.equal(offers.constraints.includes("check"), true)
    assert.equal(offers.indexExpressions, false)
    assert.equal(offers.types.includes("uuid"), true)
    assert.equal(offersOf(100_611).types.includes("uuid"), false)
    assert.deepEqual(sentencesOf(offers, "index"), [
      "MariaDB has no index on a part of the rows.",
      "MariaDB has no index on an expression.",
    ])
  })

  test("types that our own registry knows", () => {
    for (const type of offersOf(80_400).types) {
      assert.notEqual(typeNumberOf(type), null, type)
    }
  })
})
