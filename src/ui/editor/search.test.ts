import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createKeyReader } from "tui"
import { type Position, TextBuffer } from "./buffer.ts"
import type { CharacterFind, Motion } from "./motions.ts"
import { findCharacter, repeatFind, reverseFind } from "./search.ts"
import { Vim, type VimResult } from "./vim.ts"

const esc = "\x1b"

function at(line: number, column: number): Position {
  return { line, column }
}

function editorAt(text: string, cursor: Position = at(0, 0)): Vim {
  const buffer = new TextBuffer(text)
  buffer.moveTo(cursor)
  return new Vim(buffer)
}

/** Sends the bytes of some keys, as a terminal does, and returns what became of each. */
function press(vim: Vim, bytes: string): VimResult[] {
  return createKeyReader({ escapeDelay: 0 })
    .read(bytes)
    .map((key) => vim.handle(key))
}

type MotionCase = [keys: string, from: Position, to: Position, why: string]

/** Presses keys in normal mode from a place in `text`, and checks where the cursor ends. */
function motionTests(text: string, cases: readonly MotionCase[]): void {
  for (const [keys, from, to, why] of cases) {
    test(`${JSON.stringify(keys)} from ${from.line}:${from.column}: ${why}`, () => {
      const vim = editorAt(text, from)
      press(vim, keys)
      assert.deepEqual(vim.buffer.cursor, to)
      assert.equal(vim.mode, "normal")
      assert.equal(vim.pending, "")
      assert.equal(vim.buffer.text, text)
    })
  }
}

describe("f, F, t and T", () => {
  // Columns: a0 b1 x2 c3 x4 x5 d6 X7
  motionTests("abxcxxdX\nx", [
    ["fx", at(0, 0), at(0, 2), "on the character"],
    ["2fx", at(0, 0), at(0, 4), "as many as the count"],
    ["fx", at(0, 2), at(0, 4), "the character under the cursor does not count"],
    ["4fx", at(0, 0), at(0, 0), "stays when there are not that many"],
    ["fx", at(0, 6), at(0, 6), "does not go to the next line"],
    ["fX", at(0, 0), at(0, 7), "a capital is another character"],
    ["fz", at(0, 3), at(0, 3), "stays when the character is missing"],
    ["Fx", at(0, 6), at(0, 5), "back, on the character"],
    ["3Fx", at(0, 6), at(0, 2), "back, as many as the count"],
    ["Fx", at(0, 1), at(0, 1), "back, stays when the character is missing"],
    ["tx", at(0, 0), at(0, 1), "just before the character"],
    ["2tx", at(0, 0), at(0, 3), "just before, with a count"],
    ["tx", at(0, 1), at(0, 1), "already just before it"],
    ["Tx", at(0, 7), at(0, 6), "back, just after the character"],
    ["2Tx", at(0, 7), at(0, 5), "back, just after, with a count"],
  ])

  motionTests("a 1\t漢e\u0301 ;", [
    ["f1", at(0, 0), at(0, 2), "a digit is not a count"],
    ["f ", at(0, 2), at(0, 6), "a space"],
    ["f\t", at(0, 0), at(0, 3), "a tab"],
    ["f漢", at(0, 0), at(0, 4), "a wide character"],
    ["fe", at(0, 0), at(0, 0), "a letter with an accent is another character"],
    ["f;", at(0, 0), at(0, 7), "a character that is a command"],
  ])

  motionTests("", [["fx", at(0, 0), at(0, 0), "stays in an empty text"]])

  test("the keys are pending until the character is typed", () => {
    const vim = editorAt("abc")
    const results = press(vim, "2f")
    assert.deepEqual(results, [{ type: "pending" }, { type: "pending" }])
    assert.equal(vim.pending, "2f")
    assert.equal(vim.mode, "normal")
  })

  test("Escape cancels them", () => {
    const vim = editorAt("abc")
    press(vim, `f${esc}`)
    assert.equal(vim.pending, "")
    press(vim, "l")
    assert.deepEqual(vim.buffer.cursor, at(0, 1))
  })

  test("a key that types nothing gives back all the keys", () => {
    const vim = editorAt("abc")
    const last = press(vim, "2f\x05").at(-1)
    assert.ok(last?.type === "unhandled")
    assert.deepEqual(
      last.keys.map((key) => key.text),
      ["2", "f", "e"],
    )
    assert.equal(vim.pending, "")
  })

  test("they extend the selection in visual mode", () => {
    const vim = editorAt("count(id) x")
    press(vim, "vf)")
    assert.deepEqual(vim.buffer.selection, { mode: "character", start: at(0, 0), end: at(0, 9) })
    press(vim, "T(")
    assert.deepEqual(vim.buffer.selection, { mode: "character", start: at(0, 0), end: at(0, 7) })
  })
})

describe("; and ,", () => {
  // Columns: a0 x1 b2 x3 c4 x5 d6 x7
  motionTests("axbxcxdx", [
    ["fx;", at(0, 0), at(0, 3), "; goes on"],
    ["fx2;", at(0, 0), at(0, 5), "; takes a count"],
    ["fx;;,", at(0, 0), at(0, 3), ", goes the other way"],
    ["fx;;,;", at(0, 0), at(0, 5), ", does not change the way of ;"],
    ["Fx;", at(0, 6), at(0, 3), "; goes back after F"],
    ["Fx;,", at(0, 6), at(0, 5), ", goes forward after F"],
    ["tx;", at(0, 0), at(0, 2), "; after t does not stay before the same character"],
    ["tx2;", at(0, 0), at(0, 2), "with a count, that character is the first"],
    ["Tx;", at(0, 6), at(0, 4), "; after T does not stay either"],
    ["fx9;", at(0, 0), at(0, 1), "; stays when there are not that many"],
    ["fxfz,", at(0, 4), at(0, 5), "a find that failed is the one repeated"],
    [";,", at(0, 2), at(0, 2), "they stay when nothing was looked for"],
  ])

  test("they work on another line", () => {
    const vim = editorAt("ax\nbbx")
    press(vim, "fxj0;")
    assert.deepEqual(vim.buffer.cursor, at(1, 2))
  })
})

describe("as operator motions", () => {
  /** What `d` would delete: from the cursor to the target, as the span says. */
  function covered(text: string, column: number, motion: Motion, find?: CharacterFind) {
    const buffer = new TextBuffer(text)
    buffer.moveTo(at(0, column))
    const target = motion(buffer, { count: undefined, goal: 0, find })
    assert.ok(target)
    const [start, end] = [buffer.cursor, target.to].sort((a, b) => a.column - b.column)
    assert.ok(start && end)
    const past = target.span === "inclusive" ? 1 : 0
    return buffer.textIn({ start, end: at(0, end.column + past) })
  }
  const text = "sum(a, b) id"
  const forward = { character: ")", backward: false, till: false }
  const back = { character: "(", backward: true, till: false }

  test("f takes the character and t leaves it", () => {
    assert.equal(covered(text, 4, findCharacter, forward), "a, b)")
    assert.equal(covered(text, 4, findCharacter, { ...forward, till: true }), "a, b")
  })

  test("F takes the character and T leaves it, and neither takes the one under the cursor", () => {
    assert.equal(covered(text, 8, findCharacter, back), "(a, b")
    assert.equal(covered(text, 8, findCharacter, { ...back, till: true }), "a, b")
  })

  test("; and , cover what the find they stand for does", () => {
    assert.equal(covered(text, 4, repeatFind, forward), "a, b)")
    assert.equal(covered(text, 8, reverseFind, { ...forward, character: "(" }), "(a, b")
  })
})
