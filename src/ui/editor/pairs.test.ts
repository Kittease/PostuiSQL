import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { mysqlEngine } from "../../engines/mysql/mysql.engine.ts"
import { plainHighlighter } from "../value-editor/highlight.ts"
import { Highlighter as SqlHighlighter } from "./highlight.ts"
import { at, createEditor, esc, press } from "./testing.ts"
import type { Vim } from "./vim.ts"

const backspace = "\x7f"

/** Reads a text where `|` is the cursor. */
function split(marked: string): { text: string; line: number; column: number } {
  const lines = marked.slice(0, marked.indexOf("|")).split("\n")
  const column = lines.at(-1)?.length ?? 0
  return { text: marked.replace("|", ""), line: lines.length - 1, column }
}

/** An SQL editor in insert mode, where `|` is the cursor. */
function inserting(marked: string, autoPairs = true): Vim {
  const { text, line, column } = split(marked)
  const { vim } = createEditor(text, { autoPairs: () => autoPairs })
  vim.startInsert(at(line, column))
  return vim
}

/** The text with `|` at the cursor. */
function marked({ buffer }: Vim): string {
  const offset = buffer.offsetAt(buffer.cursor)
  return `${buffer.text.slice(0, offset)}|${buffer.text.slice(offset)}`
}

type Case = [from: string, keys: string, to: string, why: string]

function typingTests(cases: readonly Case[]): void {
  for (const [from, keys, to, why] of cases) {
    test(`${JSON.stringify(keys)} in ${JSON.stringify(from)}: ${why}`, () => {
      const vim = inserting(from)
      press(vim, keys)
      assert.equal(marked(vim), to)
      assert.equal(vim.mode, "insert")
    })
  }
}

describe("typing an opening one", () => {
  typingTests([
    ["count|", "(", "count(|)", "closed at the end of the text"],
    ["a|\nb", "(", "a(|)\nb", "closed at the end of a line"],
    ["a | b", "(", "a (|) b", "closed before a space"],
    ["a |\tb", "(", "a (|)\tb", "closed before a tab"],
    ["ARRAY|", "[", "ARRAY[|]", "a square bracket too"],
    ["a = |", "'", "a = '|'", "a quote too"],
    ["FROM |", '"', 'FROM "|"', "a double quote too"],
    ["E|", "'", "E'|'", "a string with a prefix"],
    ["漢é|", "(", "漢é(|)", "after wide and joined characters"],
    ["|a", "(", "(|a", "not before a word"],
    ["f(|)", "(", "f((|)", "not before a bracket"],
    ["a = |;", "'", "a = '|;", "not before a semicolon"],
    ["|'a'", "'", "'|'a'", "not before a string"],
    ["|", "{`<", "{`<|", "braces and backticks are not pairs"],
  ])
})

describe("backticks, in the SQL of a server that quotes names with them", () => {
  for (const [from, keys, to, why] of [
    ["FROM |", "`", "FROM `|`", "closed"],
    ["`a|`", "`", "`a`|", "the one that ends the name is passed"],
    ["`a`|", "`", "`a``|", "a doubled one is not a new name"],
    ["`|`", backspace, "|", "Backspace deletes both"],
    ["'|", "`", "'`|", "not in a string"],
    ["-- |", "`", "-- `|", "nor in a comment"],
    ["|", "`odd name`.(", "`odd name`.(|)", "typing a whole name gives that name"],
  ] as const) {
    test(`${JSON.stringify(keys)} in ${JSON.stringify(from)}: ${why}`, () => {
      const { text, line, column } = split(from)
      const { vim } = createEditor(
        text,
        { autoPairs: () => true },
        new SqlHighlighter(() => mysqlEngine),
      )
      vim.startInsert(at(line, column))
      press(vim, keys)
      assert.equal(marked(vim), to)
    })
  }
})

describe("typing a closing one", () => {
  typingTests([
    ["f(x|)", ")", "f(x)|", "goes past the one that is there"],
    ["a[1|]", "]", "a[1]|", "a square bracket too"],
    ["'a|'", "'", "'a'|", "the quote that ends the string"],
    ['"a|"', '"', '"a"|', "the quote that ends the name"],
    ["f(|]", ")", "f()|]", "not past another one"],
    ["f(x|", ")", "f(x)|", "inserted where there is none"],
    ["(a = (b|)", ")", "(a = (b)|)", "inserted when the next one closes another bracket"],
    ["((a; f(x|)", ")", "((a; f(x)|", "the brackets of other statements do not count"],
    ["f(')'|)", ")", "f(')')|", "nor do those of a string"],
    ["'a|''b'", "'", "'a'|''b'", "a quote inside the string is not its end"],
    ["'a'|", "'", "'a''|", "a doubled quote is not a new string"],
    ['"a"|', '"', '"a""|', "a doubled double quote neither"],
  ])
})

describe("in a string or a comment, nothing is paired", () => {
  for (const from of [
    "'a |",
    "'a | b'",
    '"a |',
    "$$ a | $$",
    "-- a |",
    "-- a | b",
    "/* a |",
    "/* | */",
  ]) {
    for (const typed of ["(", "[", "'", '"']) {
      // The quote that would end the string is not next to the cursor.
      test(`${typed} in ${JSON.stringify(from)}`, () => {
        const vim = inserting(from)
        press(vim, typed)
        assert.equal(marked(vim), from.replace("|", `${typed}|`))
      })
    }
  }
  typingTests([
    ["-- (a|)", ")", "-- (a)|)", "a closing one is inserted"],
    ["'(a|)'", ")", "'(a)|)'", "in a string too"],
    ["'(|)'", backspace, "'|)'", "Backspace deletes one character"],
    ["-- '|'", backspace, "-- |'", "in a comment too"],
    ["/* a */ |", "(", "/* a */ (|)", "after a comment, it is closed again"],
    ["'a' |", "'", "'a' '|'", "after a string too"],
  ])
})

describe("Backspace", () => {
  typingTests([
    ["f(|)", backspace, "f|", "deletes both sides of an empty pair"],
    ["a[|]", backspace, "a|", "of square brackets"],
    ["a = '|'", backspace, "a = |", "of quotes"],
    ["U&'|'", backspace, "U&|", "of quotes with a prefix"],
    ['"|"', backspace, "|", "of double quotes"],
    ["f(x|)", backspace, "f(|)", "only the character when there is something between them"],
    ["f((|)", backspace, "f(|)", "only the bracket when the other one closes another bracket"],
    ["''|''", backspace, "'|''", "only the quote when both are in a string"],
    ["(|]", backspace, "|]", "only the bracket when they do not go together"],
    ["f()|", backspace, "f(|", "only the character after a pair"],
    ["a\n|)", backspace, "a|)", "the line break at the start of a line"],
    ["|)", backspace, "|)", "nothing at the start of the text"],
  ])
})

describe("typing a whole text gives that text", () => {
  for (const text of [
    "SELECT count(*), coalesce(max(o.total), 0) FROM orders o WHERE (a = (b)) AND c IN (1, 2);",
    "SELECT 'it''s', '', '''', E'it\\'s', U&'\\0061', \"a\"\"b\", '('; -- don't (\nSELECT (1);",
    "/* it's ( */ SELECT ARRAY[[1, 2], [3]], (a[1])[2]\nFROM (\n  SELECT 1\n) q;",
    "CREATE FUNCTION f() RETURNS text AS $$ SELECT 'it' || (\"x\"); $$ LANGUAGE sql;",
    "SELECT $a$ it's ( $a$, ('a' || 'b')",
  ]) {
    test(text, () => {
      const vim = inserting("|")
      press(vim, text.replaceAll("\n", "\r"))
      assert.equal(marked(vim), `${text}|`)
    })
  }
})

test("a paste never adds a pair, nor goes past one", () => {
  const paste = (vim: Vim, text: string) => press(vim, `\x1b[200~${text}\x1b[201~`)
  for (const [from, text, to] of [
    ["|", "(", "(|"],
    ["|", "'", "'|"],
    ["f(|)", ")", "f()|)"],
    ["|", "f('a', [\"", "f('a', [\"|"],
  ] as const) {
    const vim = inserting(from)
    paste(vim, text)
    assert.equal(marked(vim), to)
  }
})

test("a pair is in the undo step of the insertion", () => {
  const vim = inserting("a |")
  press(vim, `f('x') + (y${esc}`)
  assert.equal(vim.buffer.text, "a f('x') + (y)")
  press(vim, "u")
  assert.equal(vim.buffer.text, "a ")
  press(vim, "\x12")
  assert.equal(vim.buffer.text, "a f('x') + (y)")
})

test("without the setting, what is typed is only inserted", () => {
  const vim = inserting("f|", false)
  press(vim, "('")
  assert.equal(marked(vim), "f('|")
  const pair = inserting("f(|)", false)
  press(pair, ")")
  assert.equal(marked(pair), "f()|)")
  press(pair, `${backspace}${backspace}`)
  assert.equal(marked(pair), "f|)")
})

test("a text that is not SQL has no pairs", () => {
  const { vim } = createEditor("", { autoPairs: () => true }, plainHighlighter)
  press(vim, "idon't (")
  assert.equal(marked(vim), "don't (|")
})
