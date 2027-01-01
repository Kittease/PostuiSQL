// What the interface takes from the dialect of the engine of the connection.
import assert from "node:assert/strict"
import { test } from "node:test"
import {
  fakeColumn,
  fakeTable,
  inventedAdmin,
  inventedDialect,
  inventedProfile,
} from "../core/fakes/index.ts"
import type { Change, Engine, ForeignKey } from "../core/index.ts"
import { defaultEngine } from "../engines/index.ts"
import { postgresqlEngine } from "../engines/postgresql/postgresql.engine.ts"
import { Highlighter } from "./editor/highlight.ts"
import { hasPassword } from "./history/entries.ts"
import { Review } from "./review/review.ts"
import { relationLayout } from "./structure/sections.ts"

const invented: Engine = {
  id: "invented",
  name: "InventedDB",
  capabilities: {
    schemas: true,
    databases: false,
    readOnly: true,
    explain: "plan",
    enforcesSizes: true,
  },
  profile: inventedProfile,
  types: (definitions) => defaultEngine().types(definitions),
  dialect: inventedDialect,
  describeServer: ({ version }) => `InventedDB ${version}`,
  rowSecurity: null,
  buildChanges: (changes) => ({
    statements: changes.map(({ id, kind, relation }) => ({
      kind,
      relation,
      changeIds: [id],
      sql: "ADD ?",
      params: ["1"],
      paramColumns: ["id"],
      display: 'ADD "1"',
      key: [],
      original: [],
    })),
    warnings: [],
  }),
  buildComparison: () => assert.fail("No row is compared."),
  readPlan: () => assert.fail("No plan is asked for."),
  admin: inventedAdmin,
  structure: null,
}

test("the colours of a text follow the engine of the connection when it changes", () => {
  let engine = postgresqlEngine
  const highlighter = new Highlighter(() => engine)
  const lines = ["select fetch # a"]
  const colours = () => highlighter.spans(lines, 0).map(({ syntax }) => syntax)
  assert.deepEqual(colours(), ["keyword", "keyword"])
  const tokens = highlighter.tokens(lines)
  engine = invented
  assert.deepEqual(colours(), ["keyword", "comment"])
  assert.notDeepEqual(highlighter.tokens(lines), tokens)
})

test("the dialect tells which words come before a password", () => {
  assert.equal(hasPassword("change ada SECRET BY 'x'", inventedDialect), true)
  assert.equal(hasPassword("change ada BY 'x'", inventedDialect), false)
  assert.equal(hasPassword("alter role ada password 'x'", inventedDialect), false)
  // A connection string has one in every dialect.
  assert.equal(hasPassword('copy "db://ada:x@host"', inventedDialect), true)
})

test("the Structure tab writes names as the dialect does", () => {
  const { relation } = fakeTable({
    oid: 1,
    schema: "shop",
    name: "orders",
    columns: [fakeColumn("id", "bigint")],
    primaryKey: ["id"],
    rows: [],
  })
  const key: ForeignKey = {
    name: "orders_fkey",
    from: { schema: "shop", name: "orders" },
    columns: ["id"],
    to: { schema: "crm", name: "people" },
    referencedColumns: ["ref"],
    onUpdate: "no-action",
    onDelete: "no-action",
  }
  const detail = { indexes: [], checks: [], triggers: [] }
  const keys = { outgoing: [key], incoming: [] }
  const { rows } = relationLayout(relation, detail, keys, invented)
  const cells = rows.flatMap((row) => row?.cells ?? [])
  assert.ok(cells.includes("PRIMARY KEY (`id`)"))
  assert.ok(cells.includes("→ `crm`.`people` (`ref`)"))
})

test("the Structure tab has policies only when the engine has a way to tell them", () => {
  const { relation } = fakeTable({
    oid: 1,
    schema: "shop",
    name: "orders",
    columns: [fakeColumn("id", "bigint")],
    primaryKey: ["id"],
    rows: [],
  })
  const secured = { ...relation, rowSecurity: { enabled: true, forced: false, policies: [] } }
  const detail = { indexes: [], checks: [], triggers: [] }
  const keys = { outgoing: [], incoming: [] }
  const cells = (engine: Engine) =>
    relationLayout(secured, detail, keys, engine).rows.flatMap((row) => row?.cells ?? [])
  assert.ok(cells(postgresqlEngine).includes("enabled, except for the owner"))
  assert.ok(!cells(invented).includes("enabled, except for the owner"))
  const texts = { state: () => "on for all", conditions: () => "", statement: () => "" }
  assert.ok(cells({ ...invented, rowSecurity: texts }).includes("on for all"))
})

test("the review shows the statements and the transaction of the engine", () => {
  const relation = { schema: "shop", name: "orders" }
  const change: Change = { kind: "insert", id: "a", relation, values: [] }
  const review = new Review([change], { relations: [], foreignKeys: [] }, invented, 1)
  assert.deepEqual(review.script, ["OPEN;", 'ADD "1";', "KEEP;"])
})
