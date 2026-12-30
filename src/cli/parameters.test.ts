import assert from "node:assert/strict"
import { test } from "node:test"
import { withDefaults } from "./parameters.ts"

test("a value that is given wins, then the first default", () => {
  const defaults = [
    { name: "a", value: null },
    { name: "a", value: "report" },
    { name: "a", value: "snippet" },
    { name: "b", value: "2=2" },
    { name: "c", value: "" },
  ]
  const sql = "select :a, :b, :c, :a"
  assert.deepEqual(withDefaults(sql, [], defaults), ["a=report", "b=2=2", "c="])
  assert.deepEqual(withDefaults(sql, ["b=1"], defaults), ["b=1", "a=report", "c="])
})

test("only parameters of the SQL that have a default are added", () => {
  const defaults = [
    { name: "unused", value: "1" },
    { name: "none", value: null },
  ]
  assert.deepEqual(withDefaults("select :none, ':unused'", ["ab=1"], defaults), ["ab=1"])
})
