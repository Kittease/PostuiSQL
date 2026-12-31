// What the interface takes from the dialect of the engine of the connection.
import assert from "node:assert/strict"
import { test } from "node:test"
import { inventedDialect } from "../core/fakes/index.ts"
import type { Engine } from "../core/index.ts"
import { defaultEngine } from "../engines/index.ts"
import { postgresqlEngine } from "../engines/postgresql/postgresql.engine.ts"
import { Highlighter } from "./editor/highlight.ts"
import { hasPassword } from "./history/entries.ts"

const invented: Engine = {
  id: "invented",
  name: "InventedDB",
  capabilities: { schemas: true, databases: false, readOnly: true, explain: "plan" },
  types: (definitions) => defaultEngine().types(definitions),
  dialect: inventedDialect,
  describeServer: ({ version }) => `InventedDB ${version}`,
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
