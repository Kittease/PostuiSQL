import assert from "node:assert/strict"
import { test } from "node:test"
import { endWithLineBreak, type Snippet, snippetText } from "./snippet.ts"

const snippetOf = (text: string): Snippet => ({
  scope: "repo",
  name: "a",
  text,
  title: null,
  description: null,
  params: [],
  chart: null,
})

test("the line break that ends a file is not a line of the editor", () => {
  for (const [file, text] of [
    ["", ""],
    ["\n", ""],
    ["select 1", "select 1"],
    ["select 1\n", "select 1"],
    ["select 1\r\n", "select 1"],
    ["select 1\r", "select 1"],
    ["a\nb\n\n", "a\nb\n"],
    ["\uFEFFselect 1\n", "select 1"],
  ] as const) {
    assert.equal(snippetText(snippetOf(file)), text, JSON.stringify(file))
  }
})

test("a text ends with one line break in its file, of the kind it has", () => {
  for (const [text, file] of [
    ["", ""],
    ["\n\n", ""],
    ["a", "a\n"],
    ["a\n", "a\n"],
    ["a\n\n\n", "a\n"],
    ["a\nb", "a\nb\n"],
    ["a\r\nb", "a\r\nb\r\n"],
    ["a\r\n\r\n", "a\r\n"],
    ["a\rb", "a\rb\r"],
  ] as const) {
    assert.equal(endWithLineBreak(text), file, JSON.stringify(text))
  }
})
