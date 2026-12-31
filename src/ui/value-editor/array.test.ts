import assert from "node:assert/strict"
import { test } from "node:test"
import { createTypeRegistry } from "../../engines/postgresql/types.ts"
import { prettyArray, sameArray } from "./array.ts"

const types = createTypeRegistry()
const codecOf = (name: string) => types.codec(types.oid(name) ?? 0)

test("each element is on a line of its own", () => {
  const texts = codecOf("text[]")
  assert.equal(prettyArray(texts, "{a,NULL}"), "{\n  a,\n  NULL\n}")
  assert.equal(prettyArray(texts, "{}"), "{}")
  assert.equal(
    prettyArray(texts, '{"a, b","{c}","say \\"hi\\"",""}'),
    '{\n  "a, b",\n  "{c}",\n  "say \\"hi\\"",\n  ""\n}',
  )
  assert.equal(
    prettyArray(codecOf("integer[]"), "[0:1][1:2]={{1,2},{3,4}}"),
    "[0:1][1:2]={\n  {\n    1,\n    2\n  },\n  {\n    3,\n    4\n  }\n}",
  )
})

test("the elements never change, whatever separates them", () => {
  for (const [type, text] of [
    ["text[]", '{"line\nbreak","  spaces  ",a b,"\\\\"}'],
    ["box[]", "{(1,1),(0,0);(3,3),(2,2)}"],
    ["jsonb[]", '{"{\\"a\\": [1, 2]}"}'],
    ["timestamptz[]", '{"2026-12-30 09:35:00+00",NULL}'],
  ] as const) {
    const codec = codecOf(type)
    const laidOut = prettyArray(codec, text)
    assert.ok(laidOut.includes("\n  "), type)
    assert.equal(codec.encode(laidOut), codec.encode(text), type)
    assert.ok(sameArray(codec, laidOut, text))
  }
  assert.match(
    prettyArray(codecOf("box[]"), "{(1,1),(0,0);(3,3),(2,2)}"),
    /^ {2}\(1,1\),\(0,0\);$/m,
  )
})

test("what is not an array stays as it is", () => {
  const texts = codecOf("text[]")
  for (const text of ["", "a", "{a", "{a,}"]) {
    assert.equal(prettyArray(texts, text), text)
  }
  assert.equal(sameArray(texts, "{a", "{a"), false)
})
