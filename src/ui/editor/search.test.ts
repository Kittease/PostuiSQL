import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createKeyReader } from "tui"
import { type Position, TextBuffer } from "./buffer.ts"
import type { CharacterFind, Motion } from "./motions.ts"
import { findCharacter, matchesInLine, repeatFind, reverseFind, searchForward } from "./search.ts"
import { Vim, type VimResult } from "./vim.ts"

const esc = "\x1b"
const enter = "\r"
const backspace = "\x7f"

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

/** The matched columns of a line, as `start-end`. */
function shown(vim: Vim, line = 0): string[] {
  return vim.matchesIn(line).map(({ start, end }) => `${start.column}-${end.column}`)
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
    const target = motion(buffer, { count: undefined, goal: 0, find, pattern: "id" })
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

  test("a search stops before the match", () => {
    assert.equal(covered(text, 4, searchForward), "a, b) ")
  })
})

describe("search", () => {
  const text = "select id\nfrom t\nwhere id = 1 and Id > 0"
  motionTests(text, [
    [`/id${enter}`, at(0, 0), at(0, 7), "the first match after the cursor"],
    [`/id${enter}`, at(0, 7), at(2, 6), "the match under the cursor does not count"],
    [`2/id${enter}`, at(0, 0), at(2, 6), "as many as the count"],
    [`/id${enter}n`, at(0, 0), at(2, 6), "n goes to the next match"],
    [`/id${enter}2n`, at(0, 0), at(2, 17), "n takes a count"],
    [`/id${enter}nnn`, at(0, 0), at(0, 7), "n goes around the end of the text"],
    [`/id${enter}7n`, at(0, 0), at(2, 6), "a count can go around more than once"],
    [`/select${enter}`, at(1, 0), at(0, 0), "the search itself goes around too"],
    [`/id${enter}N`, at(0, 0), at(2, 17), "N goes around the start of the text"],
    [`/id${enter}NN`, at(0, 0), at(2, 6), "N goes to the match before"],
    [`/id${enter}5N`, at(0, 0), at(2, 6), "N takes a count and goes around more than once"],
    [`/from${enter}n`, at(1, 0), at(1, 0), "a single match leads to itself"],
    [`/Id${enter}`, at(0, 0), at(2, 17), "a capital in the pattern makes case matter"],
    [`/WHERE${enter}`, at(0, 0), at(0, 0), "so capitals do not find small letters"],
    [`/= 1${enter}`, at(0, 0), at(2, 9), "spaces and digits are part of the pattern"],
  ])

  motionTests("SELECT count(*), a.b FROM été", [
    [`/count(*)${enter}`, at(0, 0), at(0, 7), "the pattern is plain text"],
    [`/a.b${enter}`, at(0, 0), at(0, 17), "a dot is a dot"],
    [`/select${enter}`, at(0, 9), at(0, 0), "small letters find capitals"],
    [`/ÉTÉ${backspace}${backspace}${backspace}été${enter}`, at(0, 0), at(0, 26), "Backspace"],
  ])

  test("a pattern that is not found is reported and nothing moves", () => {
    const vim = editorAt(text, at(1, 3))
    const last = press(vim, `/nope${enter}`).at(-1)
    assert.deepEqual(last, { type: "handled" })
    assert.deepEqual(vim.buffer.cursor, at(1, 3))
    assert.equal(vim.message, '"nope" was not found.')
    press(vim, "l")
    assert.equal(vim.message, undefined)
    press(vim, "n")
    assert.equal(vim.message, '"nope" was not found.')
    assert.deepEqual(vim.buffer.cursor, at(1, 4))
  })

  test("a search that finds something reports nothing", () => {
    const vim = editorAt(text)
    press(vim, `/id${enter}`)
    assert.equal(vim.message, undefined)
  })

  test("an empty pattern repeats the last search", () => {
    const vim = editorAt(text)
    press(vim, `/id${enter}`)
    press(vim, `/${enter}`)
    assert.deepEqual(vim.buffer.cursor, at(2, 6))
    press(vim, "n")
    assert.deepEqual(vim.buffer.cursor, at(2, 17))
  })

  test("without a search to repeat, the user is told", () => {
    for (const keys of [`/${enter}`, "n", "N"]) {
      const vim = editorAt(text, at(1, 1))
      press(vim, keys)
      assert.equal(vim.message, "There is no search to repeat. Type / and the text to look for.")
      assert.deepEqual(vim.buffer.cursor, at(1, 1))
    }
  })

  test("n finds what an edit has added", () => {
    const vim = editorAt("a id")
    press(vim, `/id${enter}`)
    press(vim, "A id")
    press(vim, esc)
    press(vim, "0nn")
    assert.deepEqual(vim.buffer.cursor, at(0, 5))
  })

  test("it extends the selection in visual mode", () => {
    const vim = editorAt(text)
    press(vim, `v/from${enter}`)
    assert.equal(vim.mode, "visual")
    assert.deepEqual(vim.buffer.selection, { mode: "character", start: at(0, 0), end: at(1, 1) })
  })
})

describe("typing a pattern", () => {
  test("the pattern is shown, commands and digits included, in command mode", () => {
    const vim = editorAt("one\ntwo")
    assert.equal(vim.prompt, undefined)
    const results = press(vim, "2/jn 0")
    assert.ok(results.every((result) => result.type === "pending"))
    assert.equal(vim.prompt, "jn 0")
    assert.equal(vim.pending, "2/")
    assert.equal(vim.mode, "command")
    assert.deepEqual(vim.buffer.cursor, at(0, 0))
    press(vim, enter)
    assert.equal(vim.prompt, undefined)
    assert.equal(vim.mode, "normal")
  })

  test("Escape cancels it and keeps the last pattern", () => {
    const vim = editorAt("a b a b")
    press(vim, `/b${enter}`)
    press(vim, `/a${esc}`)
    assert.equal(vim.prompt, undefined)
    assert.deepEqual(vim.buffer.cursor, at(0, 2))
    press(vim, "n")
    assert.deepEqual(vim.buffer.cursor, at(0, 6))
  })

  test("Escape goes back to visual mode when it came from there", () => {
    const vim = editorAt("a b")
    press(vim, `v/b${esc}`)
    assert.equal(vim.mode, "visual")
  })

  test("Backspace deletes a whole character, and leaves an empty pattern", () => {
    const vim = editorAt("abc")
    press(vim, `/ae\u0301${backspace}`)
    assert.equal(vim.prompt, "a")
    press(vim, backspace)
    assert.equal(vim.prompt, "")
    press(vim, backspace)
    assert.equal(vim.prompt, undefined)
    assert.equal(vim.mode, "normal")
  })

  test("a paste adds its first line", () => {
    const vim = editorAt("select id")
    press(vim, "/\x1b[200~id\r\nfrom\x1b[201~")
    assert.equal(vim.prompt, "id")
    press(vim, enter)
    assert.deepEqual(vim.buffer.cursor, at(0, 7))
  })

  test("a key that types nothing is unhandled and keeps the pattern", () => {
    const vim = editorAt("abc")
    press(vim, "/a")
    assert.equal(press(vim, "\t")[0]?.type, "unhandled")
    assert.equal(vim.prompt, "a")
  })

  test("reset drops it", () => {
    const vim = editorAt("abc")
    press(vim, "/a")
    vim.reset()
    assert.equal(vim.prompt, undefined)
    assert.equal(vim.mode, "normal")
  })
})

describe("matches to highlight", () => {
  test("they are those of the last search, in each line", () => {
    const vim = editorAt("id, Id\nnone\n漢id")
    assert.deepEqual(shown(vim), [])
    press(vim, `/id${enter}`)
    assert.deepEqual(
      [0, 1, 2, 3].map((line) => shown(vim, line)),
      [["0-2", "4-6"], [], ["1-3"], []],
    )
  })

  test("they follow the pattern while it is typed", () => {
    const vim = editorAt("abc ab")
    press(vim, `/abc${enter}`)
    press(vim, "/")
    assert.deepEqual(shown(vim), ["0-3"])
    press(vim, "ab")
    assert.deepEqual(shown(vim), ["0-2", "4-6"])
    press(vim, esc)
    assert.deepEqual(shown(vim), ["0-3"])
  })

  test("they follow the edits", () => {
    const vim = editorAt("ab")
    press(vim, `/ab${enter}`)
    press(vim, "iab ")
    assert.deepEqual(shown(vim), ["0-2", "3-5"])
  })

  test("Escape in normal mode hides them until the next search", () => {
    const vim = editorAt("ab ab")
    press(vim, `/ab${enter}`)
    assert.deepEqual(press(vim, esc), [{ type: "handled" }])
    assert.deepEqual(shown(vim), [])
    assert.equal(press(vim, esc)[0]?.type, "unhandled")
    press(vim, "n")
    assert.deepEqual(shown(vim), ["0-2", "3-5"])
  })

  test("matches do not overlap, and an empty pattern has none", () => {
    const buffer = new TextBuffer("aaaaa")
    const columns = matchesInLine(buffer, 0, "aa").map(({ start }) => start.column)
    assert.deepEqual(columns, [0, 2])
    assert.deepEqual(matchesInLine(buffer, 0, ""), [])
  })

  test("a letter does not match the same letter with an accent", () => {
    assert.deepEqual(matchesInLine(new TextBuffer("e\u0301"), 0, "e"), [])
  })
})
