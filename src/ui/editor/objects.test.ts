import assert from "node:assert/strict"
import { describe, test } from "node:test"
import {
  blockCases,
  doubledCases,
  paragraphCases,
  placeCases,
  quoteCases,
  type VimCase,
  wordCases,
} from "../../../test/fixtures/vim-objects.ts"
import { timeLimit } from "../../../test/helpers/speed.ts"
import { postgresqlEngine } from "../../engines/postgresql/postgresql.engine.ts"
import { splitStatements } from "../../engines/postgresql/sql.ts"
import type { Position } from "./buffer.ts"
import { formatInBuffer } from "./format.ts"
import { at, editorAt, esc, press, unhandledText } from "./testing.ts"
import type { Vim } from "./vim.ts"

function marked(text: string): { text: string; cursor: Position } {
  const before = text.slice(0, text.indexOf("|")).split("\n")
  return {
    text: text.replace("|", ""),
    cursor: at(before.length - 1, before.at(-1)?.length ?? 0),
  }
}

/** An editor of SQL with the cursor at `|`. */
function sqlAt(text: string): Vim {
  const start = marked(text)
  return editorAt(start.text, start.cursor, {
    statements: ({ text }) => splitStatements(text),
    format: (buffer, lines) => formatInBuffer(buffer, lines, postgresqlEngine.dialect),
  })
}

function checkCase([keys, before, after, register]: VimCase): void {
  const vim = sqlAt(before)
  press(vim, keys.replaceAll(" ", ""))
  const expected = marked(after)
  assert.equal(vim.buffer.text, expected.text)
  assert.equal(vim.mode, "normal")
  assert.deepEqual(vim.buffer.cursor, expected.cursor)
  assert.equal(vim.register.plainText, register)
  assert.equal(vim.pending, "")
}

function objectTests(cases: readonly VimCase[]): void {
  for (const one of cases) {
    const [keys, before, , , why] = one
    test(`${JSON.stringify(keys)} on ${JSON.stringify(before)}: ${why}`, () => checkCase(one))
  }
}

describe("each object, as in vim 9.1", () => objectTests(placeCases))
describe("words, as in vim 9.1", () => objectTests(wordCases))
describe("brackets, as in vim 9.1", () => objectTests(blockCases))
describe("quotes, as in vim 9.1", () => objectTests(quoteCases))
describe("a quote that is doubled, as a quote after a backslash in vim 9.1", () =>
  objectTests(doubledCases))
describe("paragraphs, as in vim 9.1", () => objectTests(paragraphCases))

describe("statements, where vim has sentences", () => {
  objectTests([
    ["dis", "select 1;\n|select 2;\nselect 3;", "select 1;\n|;\nselect 3;", "select 2", "start"],
    ["dis", "select 1;\nsel|ect 2;\nselect 3;", "select 1;\n|;\nselect 3;", "select 2", "middle"],
    ["dis", "select 1;\nselect 2|;\nselect 3;", "select 1;\n|;\nselect 3;", "select 2", "end"],
    [`cisX${esc}`, "a;\nb|c\n  d;", "a;\n|X;", "bc\n  d", "the semicolon stays"],
    ["yis", "a;\nb|c\n  d;", "a;\n|bc\n  d;", "bc\n  d", "several lines stay characters"],
    ["v is d", "a;\nb|c\n  d;", "a;\n|;", "bc\n  d", "in visual mode"],
    ["das", "a;\n|b\n  c;\n\nd;", "a;\n|d;", "b\n  c;\n\n", "its lines and the blank ones after"],
    ["das", "a;\n\nb|b;", "|a;", "\nbb;\n", "the last one: the blank lines before"],
    ["das", "a;\n  b|b;\n  c;", "a;\n  |c;", "  bb;\n", "the indent of the next one stays"],
    [`casX${esc}`, "a;\nb|b;\nc;", "a;\n|X\nc;", "bb;\n", "c leaves a line to type in"],
    ["yas", "a;\nb|b;\nc;", "a;\n|bb;\nc;", "bb;\n", "y takes whole lines"],
    ["v as d", "a;\nb|b;\nc;", "a;\n|c;", "bb;\n", "in visual mode"],
    ["das", "a; b|b; c;", "a; |c;", "bb; ", "on a shared line, the blanks after"],
    ["das", "a; b|b;\nc;", "a|;\nc;", " bb;", "or those before"],
    ["das", "a;\nb|b; -- note\nc;", "a;\n|-- note\nc;", "bb; ", "a comment stays"],
    ["das", "-- note\n|a;\nb;", "-- note\n|b;", "a;\n", "also before it"],
    ["das", "select ';', |1; b;", "|b;", "select ';', 1; ", "a semicolon in a string"],
    ["das", "do $$ begin |x; end $$; b;", "|b;", "do $$ begin x; end $$; ", "or in a body"],
    ["d2as", "|a;\nb;\nc;", "|c;", "a;\nb;\n", "with a count"],
    ["d2is", "|a;\nb;\nc;", "|;\nc;", "a;\nb", "with a count, without the last semicolon"],
    ["d9as", "a;\n|b;\nc;", "|a;", "b;\nc;\n", "as far as there are"],
    ["dis", "  |  ", "  |  ", "", "nothing without a statement"],
    ["das", "-- no|te", "-- no|te", "", "a comment alone is none"],
    ["v is is d", "|aa;\nb;\nc;", "|;\nc;", "aa;\nb", "a selection grows by a statement"],
    ["v as as d", "|a;\n\nb;\n\nc;", "|c;", "a;\n\nb;\n\n", "by whole lines"],
    ["v h is d", "aa; bb; c|c;", "aa; |;", "bb; cc", "backwards"],
  ])

  test("vis selects what Enter would run, also from the comment before it", () => {
    const vim = sqlAt("select 1;\n-- the |second\nselect 2;")
    press(vim, "vis")
    const { selection } = vim.buffer
    assert.ok(selection)
    assert.equal(vim.buffer.textIn(selection), "select 2")
  })

  test("without statements, as in a value that is no SQL, they do nothing", () => {
    const vim = editorAt("a. b.")
    for (const keys of ["dis", "cas", "vis"]) {
      press(vim, keys)
      assert.equal(vim.buffer.text, "a. b.")
    }
    assert.equal(vim.mode, "visual")
  })
})

describe("the other operators and keys", () => {
  test("= formats the lines of an object", () => {
    const vim = sqlAt("select 1;\nselect |a from t where b=1;")
    press(vim, "=is")
    assert.match(vim.buffer.text, /^select 1;\nSELECT a\nFROM t/)
  })

  test("an object that selected a string with a doubled quote takes its quotes next", () => {
    checkCase(["v i' i' d", "x = 'it''|s' or", "x = | or", "'it''s'", ""])
  })

  test("wide characters and joined ones are one each", () => {
    checkCase(["di(", "é漢(|👩‍💻漢) x", "é漢(|) x", "👩‍💻漢", ""])
    checkCase(["da'", "漢 '漢|é' x", "漢 |x", "'漢é' ", ""])
    checkCase(["diw", "a 漢|é b", "a | b", "漢é", ""])
  })

  test("the deletion and what is typed after c are one undo step", () => {
    const vim = sqlAt("f(a, |b)")
    press(vim, `ci(c${esc}`)
    assert.equal(vim.buffer.text, "f(c)")
    press(vim, "u")
    assert.equal(vim.buffer.text, "f(a, b)")
    assert.equal(vim.buffer.undo(), false)
  })

  test("i and a insert as before when no operator waits", () => {
    const vim = editorAt("ab")
    press(vim, `iw${esc}aw${esc}`)
    assert.equal(vim.buffer.text, "wwab")
  })

  test("the keys typed so far are shown", () => {
    const vim = editorAt("one two")
    press(vim, "2d3i")
    assert.equal(vim.pending, "2d3i")
    press(vim, esc)
    assert.equal(vim.pending, "")
    press(vim, "v2a")
    assert.equal(vim.pending, "2a")
  })

  test("a key that ends no object does nothing, and the selection stays", () => {
    // Given to the keymap, the q of viq would quit the app.
    const vim = editorAt("one two")
    assert.deepEqual(unhandledText(press(vim, "vliqa\r")), [])
    assert.equal(vim.mode, "visual")
    assert.deepEqual(vim.buffer.selection, { mode: "character", start: at(0, 0), end: at(0, 2) })
    assert.equal(vim.recording, undefined)
    assert.deepEqual(unhandledText(press(vim, "!")), ["!"])
  })

  test("5,000 lines are read in no time", () => {
    const vim = sqlAt(`|(${"select f(a, 'b');\n".repeat(5000)})`)
    const limit = timeLimit(1000)
    for (const keys of ["yi(", "ya(", "yip", "yis", "y999999aw"]) {
      const start = performance.now()
      press(vim, keys)
      const time = performance.now() - start
      assert.ok(time < limit, `${keys} took ${time} ms`)
    }
  })
})
