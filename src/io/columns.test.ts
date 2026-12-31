import assert from "node:assert/strict"
import { test } from "node:test"
import { computedField, inventedDialect } from "../core/fakes/index.ts"
import type { TypeRegistry, ValueOutput } from "../core/index.ts"
import { createTypeRegistry } from "../engines/postgresql/types.ts"
import { jsonLinesWriter } from "./json.ts"
import { resultColumns } from "./result-columns.ts"
import { ownColumn, writeAll } from "./rows.ts"
import { insertWriter } from "./sql.ts"

const outputs: readonly ValueOutput[] = ["text", "boolean", "number", "json"]

/** The types of an engine whose numbers mean something else than those of PostgreSQL. */
const invented: TypeRegistry = {
  ...createTypeRegistry(),
  output: (oid) => outputs[oid] ?? "text",
  elementOid: (oid) => (oid === 1700 ? 2 : null),
}

test("a column says what its engine makes of its values, whatever the numbers", () => {
  const fields = [1, 2, 3, 16, 1700].map((oid) => computedField(`t${oid}`, oid))
  const columns = resultColumns(fields, invented)
  assert.deepEqual(columns, [
    ownColumn("t1", "boolean"),
    ownColumn("t2", "number"),
    ownColumn("t3", "json"),
    ownColumn("t16", "text"),
    { name: "t1700", output: "text", elements: "number" },
  ])
  assert.equal(
    writeAll(jsonLinesWriter(columns), [["t", "1.50", "[1]", "t", "{1,NULL}"]]),
    '{"t1":true,"t2":1.50,"t3":[1],"t16":"t","t1700":[1,null]}\n',
  )
})

test("an INSERT is written in the dialect it is given", () => {
  const columns = [
    { name: "id", typeOid: 1, identityAlways: true },
    { name: "note", typeOid: 2 },
  ]
  assert.equal(
    writeAll(insertWriter(columns, { schema: "shop", table: "t" }, inventedDialect), [["7", null]]),
    'INSERT INTO `shop`.`t` (`id`, `note`) FORCING IDS VALUES\n  ("7", NULL);\n',
  )
  const computed = [{ name: "total", typeOid: 1, generated: true }]
  assert.equal(
    writeAll(insertWriter(computed, { table: "t" }, inventedDialect), [["7"]]),
    "INSERT INTO `t` () VALUES ();\n",
  )
})
