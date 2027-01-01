import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { jsonObjectOf } from "./json.ts"

describe("the members of an object of JSON", () => {
  const read = (text: string) => jsonObjectOf(JSON.parse(text))

  test("are in the order of the text, with the last value of a name", () => {
    const members = [...(read('{"b": 1, "a b": [2], "c": null, "b": {"d": 3}}') ?? [])]
    assert.deepEqual(members, [
      ["b", { d: 3 }],
      ["a b", [2]],
      ["c", null],
    ])
    assert.equal(read("{}")?.size, 0)
  })

  test("are only those of the text", () => {
    assert.equal(read("{}")?.get("toString"), undefined)
    assert.equal(read('{"__proto__": 1}')?.get("__proto__"), 1)
  })

  test("are null for anything else", () => {
    for (const text of ["null", "1", '"text"', "true", "[]", '[{"a": 1}]']) {
      assert.equal(read(text), null, text)
    }
  })
})
