import assert from "node:assert/strict"
import { describe, test } from "node:test"
import type { VimCase } from "../../../test/fixtures/vim-objects.ts"
import {
  characterCases,
  insertCases,
  operatorCases,
  otherCases,
  selectionCases,
} from "../../../test/fixtures/vim-repeat.ts"
import { timeLimit } from "../../../test/helpers/speed.ts"
import { postgresqlEngine } from "../../engines/postgresql/postgresql.engine.ts"
import { splitStatements } from "../../engines/postgresql/sql.ts"
import type { Position } from "./buffer.ts"
import { formatInBuffer } from "./format.ts"
import { LastChange } from "./repeat.ts"
import { at, createEditor, editorAt, esc, press } from "./testing.ts"
import type { Vim } from "./vim.ts"

const backspace = "\x7f"
const undo = "u"

function cursorOf(text: string): Position {
  const before = text.slice(0, text.indexOf("|")).split("\n")
  return at(before.length - 1, Array.from(before.at(-1) ?? "").length)
}

/** The text with `|` at the cursor. */
function marked({ buffer }: Vim): string {
  const offset = buffer.offsetAt(buffer.cursor)
  return `${buffer.text.slice(0, offset)}|${buffer.text.slice(offset)}`
}

function vimTests(cases: readonly VimCase[]): void {
  for (const [keys, before, after, register, why] of cases) {
    test(`${JSON.stringify(keys)} on ${JSON.stringify(before)}: ${why}`, () => {
      const vim = editorAt(before.replace("|", ""), cursorOf(before))
      press(vim, keys.replaceAll(" ", ""))
      assert.equal(marked(vim), after)
      assert.equal(vim.mode, "normal")
      assert.equal(vim.register.plainText, register)
      assert.equal(vim.pending, "")
    })
  }
}

describe("an operator repeated, as in vim 9.1", () => vimTests(operatorCases))
describe("an insertion repeated, as in vim 9.1", () => vimTests(insertCases))
describe("a change of characters repeated, as in vim 9.1", () => vimTests(characterCases))
describe("a change of a selection repeated, as in vim 9.1", () => vimTests(selectionCases))
describe("what . does not repeat, as in vim 9.1", () => vimTests(otherCases))

/** An SQL editor in normal mode that closes the pairs, with the cursor at `|`. */
function sqlAt(text: string): Vim {
  const { vim } = createEditor(text.replace("|", ""), {
    autoPairs: () => true,
    statements: ({ text }) => splitStatements(text),
    format: (buffer, lines) => formatInBuffer(buffer, lines, postgresqlEngine.dialect),
  })
  vim.moveTo(cursorOf(text))
  return vim
}

describe("what was typed with pairs that are closed", () => {
  const cases: readonly (readonly [keys: string, before: string, after: string, why: string])[] = [
    [`Af(a)${esc}j.`, "|x\ny", "xf(a)\nyf(a|)", "typed to its end, it is the same text"],
    [`Af(a${esc}j.`, "|x\ny", "xf(a)\nyf(|a)", "closed here, it is closed there"],
    [`if(a${esc}j0.`, "| x\ny", "f(a) x\nf(|a)y", "even where typing would not close it"],
    [`A 'b'${esc}j.`, "|x\ny", "x 'b'\ny 'b|'", "a quote"],
    [`Af(${backspace}g${esc}j.`, "|x\ny", "xfg\nyf|g", "a pair that was erased"],
    [`3Af()${esc}`, "|x", "xf()f()f(|)", "with a count"],
    [`2Af(a${esc}`, "|x", "xf(af(|a))", "with a count, from where the cursor was"],
    [`i, 1)${esc}jlll.`, "f(a|)\nf(b)", "f(a, 1)\nf(b, 1|)", "past a bracket that was there"],
    [`i, 1)${esc}j0.`, "f(a|)\nb", "f(a, 1)\n, 1|)b", "or typed, where there is none"],
    [`i${backspace}${esc}j0ll.`, "f(|)\ng()", "f\n|g", "both sides of a pair that was there"],
  ]
  for (const [keys, before, after, why] of cases) {
    test(`${JSON.stringify(keys)} in ${JSON.stringify(before)}: ${why}`, () => {
      const vim = sqlAt(before)
      press(vim, keys)
      assert.equal(marked(vim), after)
      press(vim, "99u")
      assert.equal(vim.buffer.text, before.replace("|", ""))
    })
  }

  test("a repeated change is one undo step", () => {
    const vim = sqlAt("|x\ny")
    press(vim, `Af(a, 'b')${esc}j3.`)
    assert.equal(vim.buffer.lines[1], "yf(a, 'b')f(a, 'b')f(a, 'b')")
    press(vim, undo)
    assert.equal(vim.buffer.text, "xf(a, 'b')\ny")
  })
})

describe("other changes", () => {
  test("a statement, and = on lines", () => {
    const vim = sqlAt("|select 1;\nselect 2;\nselect 3;")
    press(vim, "das.")
    assert.equal(vim.buffer.text, "select 3;")
    const other = sqlAt("|select a from t;\n\nselect b from t;")
    press(other, "==G.")
    assert.equal(other.buffer.text, "SELECT a\nFROM t;\n\nSELECT b\nFROM t;")
    press(other, undo)
    assert.equal(other.buffer.text, "SELECT a\nFROM t;\n\nselect b from t;")
  })

  test("a paste in insert mode is a part of what was typed", () => {
    const vim = editorAt("x\ny")
    press(vim, `A(\x1b[200~1,\r\n2\x1b[201~)${esc}G.`)
    assert.equal(vim.buffer.text, "x(1,\n2)\ny(1,\n2)")
  })

  test("a suggestion that is accepted is whole, without what was there before", () => {
    const vim = editorAt("cust\ncust")
    press(vim, "Ao")
    vim.complete({ start: at(0, 0), end: at(0, 5) }, "customers")
    press(vim, ` c${esc}j$.`)
    assert.equal(vim.buffer.text, "customers c\ncustomers c")
  })

  test("a suggestion that changes the letters takes the place of those typed", () => {
    const vim = editorAt("a x\nb x", at(0, 1))
    press(vim, "a sel")
    vim.complete({ start: at(0, 3), end: at(0, 7) }, "SELECT ")
    press(vim, `${esc}j0l.`)
    // The x after the cursor was a part of the name.
    assert.equal(vim.buffer.text, "a  SELECT \nb  SELECT ")
  })

  test("what is typed after the mouse moved the cursor is a change of its own", () => {
    const vim = editorAt("abc\ndef")
    press(vim, "3iX")
    vim.goTo(at(1, 1))
    press(vim, `Y${esc}$.`)
    assert.equal(vim.buffer.text, "Xabc\ndYeYf")
  })

  test("leaving the editor ends what was typed, with its count", () => {
    const vim = editorAt("")
    press(vim, "2ia")
    vim.settle()
    assert.equal(vim.buffer.text, "aa")
    press(vim, ".")
    assert.equal(vim.buffer.text, "aaaa")
  })

  test("a change that took other lines than now takes those there are", () => {
    const vim = editorAt("ab\ncd\nef\ngh\n漢字")
    press(vim, `vjcX${esc}G.`)
    assert.equal(vim.buffer.text, "Xd\nef\ngh\nX字")
  })
})

test("two editors with one last change repeat that of the other", () => {
  const lastChange = new LastChange()
  const first = editorAt("one", at(0, 0), { lastChange })
  const second = editorAt("two", at(0, 0), { lastChange })
  press(first, `cwX${esc}`)
  press(second, ".")
  assert.equal(second.buffer.text, "X")
  press(second, "u")
  assert.equal(second.buffer.text, "two")
})

test("without a change before, . says so", () => {
  const vim = editorAt("one")
  press(vim, "3.")
  assert.equal(vim.message, "There is no change to repeat yet.")
  press(vim, "x.")
  assert.equal(vim.message, undefined)
  assert.equal(vim.buffer.text, "e")
})

test("the count that is typed is shown", () => {
  const vim = editorAt("one two three")
  press(vim, "dw2")
  assert.equal(vim.pending, "2")
  press(vim, ".")
  assert.equal(vim.pending, "")
  assert.equal(vim.buffer.text, "")
})

test("a huge count ends, and does not exhaust the memory", () => {
  const limit = timeLimit(3000)
  for (const keys of [
    `999999999iabc${esc}`,
    `iabc${esc}999999999.`,
    `999999999if(${esc}`,
    `999999999a${backspace}${esc}`,
    "999999999~",
    "999999999J",
  ]) {
    const vim = sqlAt("|select 1\nfrom t")
    const start = performance.now()
    press(vim, keys)
    const time = performance.now() - start
    assert.ok(vim.buffer.text.length < 20_000_000, keys)
    assert.ok(time < limit, `${keys} took ${time} ms`)
  }
})
