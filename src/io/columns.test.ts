import assert from "node:assert/strict"
import { test } from "node:test"
import { computedField } from "../core/fakes/index.ts"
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

test("the literals of an INSERT follow the engine too", () => {
  const columns = [1, 2, 16, 23].map((typeOid) => ({ name: `t${typeOid}`, typeOid }))
  assert.equal(
    writeAll(insertWriter(columns, { table: "t" }, invented), [["t", "1.50", "t", "7"]]),
    "INSERT INTO t (t1, t2, t16, t23) VALUES\n  (true, 1.50, 't', '7');\n",
  )
})
