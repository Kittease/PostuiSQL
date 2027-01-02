// The tables that a change waits for. `change-tables.int.test.ts` shows that the servers wait for them.
import assert from "node:assert/strict"
import { test } from "node:test"
import type {
  ForeignKey,
  NewConstraint,
  RelationRef,
  StructureChange,
  TableParts,
} from "../../core/index.ts"
import { mariadbDialect } from "../mariadb/dialect.ts"
import type { CatalogSource } from "./catalog-texts.ts"
import { mysqlDialect } from "./dialect.ts"
import { inUseOf, waitsInInnodb } from "./structure-waits.ts"

const mysql: CatalogSource = { dialect: mysqlDialect, isMariaDb: false }
const mariadb: CatalogSource = { dialect: mariadbDialect, isMariaDb: true }

const ref = (name: string): RelationRef => ({ schema: "shop", name })
const relation = ref("notes")

function key(from: string, to: string): ForeignKey {
  return {
    name: `${from}_${to}_fkey`,
    from: ref(from),
    columns: ["a"],
    to: ref(to),
    referencedColumns: ["id"],
    onUpdate: "no-action",
    onDelete: "no-action",
  }
}

function tableWith(...foreignKeys: readonly ForeignKey[]): TableParts {
  return {
    relation: {
      oid: 1,
      kind: "table",
      estimatedRows: 1,
      columns: [],
      primaryKey: null,
      uniqueKeys: [],
      rowSecurity: { enabled: false, forced: false, policies: [] },
      schema: "shop",
      name: "notes",
      withoutRollback: null,
    },
    detail: { indexes: [], checks: [], triggers: [] },
    foreignKeys,
  }
}

const toLabels: NewConstraint = {
  kind: "foreign-key",
  name: null,
  columns: ["a"],
  to: ref("labels"),
  referencedColumns: ["id"],
  onUpdate: "no-action",
  onDelete: "no-action",
}
const unique: NewConstraint = { kind: "unique", name: null, columns: ["a"] }
const dropColumn: StructureChange = { kind: "drop-column", relation, column: "b" }
const addKey: StructureChange = { kind: "add-constraint", relation, constraint: toLabels }

/** `notes` references `owners` and itself, and `pages` references it. */
const linked = tableWith(key("notes", "owners"), key("notes", "notes"), key("pages", "notes"))

test("a table without a foreign key is the only one that is waited for", () => {
  for (const source of [mysql, mariadb]) {
    const text = "shop.notes is used by another session."
    assert.equal(inUseOf(dropColumn, tableWith(), source), text)
    assert.equal(
      inUseOf({ kind: "add-constraint", relation, constraint: unique }, tableWith(), source),
      text,
    )
  }
})

test("MySQL needs the tables that reference the one that changes", () => {
  const text = "shop.notes or shop.pages is used by another session."
  assert.equal(inUseOf(dropColumn, linked, mysql), text)
  const dropUnique: StructureChange = {
    kind: "drop-constraint",
    relation,
    name: "one",
    of: "unique",
  }
  assert.equal(inUseOf(dropUnique, linked, mysql), text)
})

test("MySQL also needs those that it references when its foreign keys are concerned", () => {
  const text = "shop.notes or shop.owners or shop.pages is used by another session."
  const changes: readonly StructureChange[] = [
    { kind: "rename-table", relation, name: "others" },
    { kind: "drop-table", relation },
    { kind: "drop-constraint", relation, name: "notes_owners_fkey", of: "foreign-key" },
  ]
  for (const change of changes) {
    assert.equal(inUseOf(change, linked, mysql), text, change.kind)
  }
})

test("MariaDB needs all the tables that a foreign key links, whatever the change", () => {
  assert.equal(
    inUseOf(dropColumn, linked, mariadb),
    "shop.notes or shop.owners or shop.pages is used by another session.",
  )
  assert.equal(
    inUseOf(addKey, tableWith(key("notes", "owners")), mariadb),
    "shop.notes or shop.labels or shop.owners is used by another session.",
  )
})

test("InnoDB makes a change of MariaDB wait for the tables that reference this one", () => {
  assert.equal(waitsInInnodb(dropColumn, linked, mariadb), true)
  assert.equal(waitsInInnodb(dropColumn, linked, mysql), false)
  const own = tableWith(key("notes", "owners"), key("notes", "notes"))
  assert.equal(waitsInInnodb(dropColumn, own, mariadb), false)
  assert.equal(waitsInInnodb(dropColumn, null, mariadb), false)
})

test("a new foreign key needs the table that it references", () => {
  for (const source of [mysql, mariadb]) {
    assert.equal(
      inUseOf(addKey, tableWith(), source),
      "shop.notes or shop.labels is used by another session.",
    )
  }
})

test("many tables are counted, and not named", () => {
  const many = tableWith(...["a", "b", "c", "d"].map((name) => key(name, "notes")))
  assert.equal(
    inUseOf(dropColumn, many, mysql),
    "shop.notes or one of the 4 tables that a foreign key links to it is used by another session.",
  )
})

test("nobody uses a new table, only those that it references", () => {
  const create = (...constraints: readonly NewConstraint[]): StructureChange => ({
    kind: "create-table",
    relation,
    columns: [],
    constraints,
  })
  assert.equal(inUseOf(create(unique), null, mysql), null)
  assert.equal(
    inUseOf(create(unique, toLabels), null, mysql),
    "shop.labels is used by another session.",
  )
})
