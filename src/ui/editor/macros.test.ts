import assert from "node:assert/strict"
import { describe, test } from "node:test"
import {
  type MacroCase,
  nameCases,
  nestedCases,
  playCases,
  stopCases,
  undoCases,
} from "../../../test/fixtures/vim-macros.ts"
import { timeLimit } from "../../../test/helpers/speed.ts"
import type { Position } from "./buffer.ts"
import { Macros, maxPlays } from "./macros.ts"
import { plainTextOf, Registers } from "./registers.ts"
import { at, editorAt, esc, press, unhandledText } from "./testing.ts"
import type { Vim, VimOptions } from "./vim.ts"

function cursorOf(text: string): Position {
  const before = text.slice(0, text.indexOf("|")).split("\n")
  return at(before.length - 1, Array.from(before.at(-1) ?? "").length)
}

/** An editor whose cursor is at `|`, with these registers: their name, then their text. */
function open(text: string, given: readonly string[] = [], options: VimOptions = {}): Vim {
  const vim = editorAt(text.replace("|", ""), cursorOf(text), options)
  for (const register of given) {
    vim.register.record(register.charAt(0), register.slice(1))
  }
  return vim
}

/** The text with `|` at the cursor. */
function marked({ buffer }: Vim): string {
  const offset = buffer.offsetAt(buffer.cursor)
  return `${buffer.text.slice(0, offset)}|${buffer.text.slice(offset)}`
}

function held(vim: Vim, name: string): string {
  const taken = vim.register.get(name)
  return taken === undefined ? "" : plainTextOf(taken)
}

/** Plays what is left of a macro. */
function playAll(vim: Vim): void {
  while (vim.playing !== undefined) {
    vim.playTurn()
  }
}

function vimTests(cases: readonly MacroCase[]): void {
  for (const [keys, given, before, after, registers, why] of cases) {
    const from = given.length === 0 ? "" : ` with ${JSON.stringify(given)}`
    test(`${JSON.stringify(keys)}${from} on ${JSON.stringify(before)}: ${why}`, () => {
      const vim = open(before, given)
      press(vim, keys.replaceAll(" ", ""))
      playAll(vim)
      assert.equal(marked(vim), after)
      assert.equal(vim.mode, "normal")
      assert.deepEqual(
        registers.map((one) => one.charAt(0) + held(vim, one.charAt(0))),
        registers,
      )
      assert.equal(vim.recording, undefined)
      assert.equal(vim.pending, "")
    })
  }
}

describe("keys recorded and played, as in vim 9.1", () => vimTests(playCases))
describe("the names of the macros, as in vim 9.1", () => vimTests(nameCases))
describe("macros that play others, as in vim 9.1", () => vimTests(nestedCases))
describe("undo and the dot, as in vim 9.1", () => vimTests(undoCases))
describe("what stops a macro, as in vim 9.1", () => vimTests(stopCases))

describe("what is recorded", () => {
  test("the editor tells which register it goes to", () => {
    const vim = open("|ab")
    assert.equal(vim.recording, undefined)
    press(vim, "q")
    assert.equal(vim.pending, "q")
    press(vim, "B")
    assert.equal(vim.recording, "B")
    press(vim, "q")
    assert.equal(vim.recording, undefined)
  })

  test("a name that no macro can have records nothing, and says so", () => {
    for (const name of ["-", "_", "+", "*", "!", "é", " "]) {
      const vim = open("|ab")
      assert.deepEqual(unhandledText(press(vim, `q${name}`)), [], name)
      assert.equal(vim.recording, undefined, name)
      assert.match(vim.message ?? "", /recorded in a register from a to z.+:q quits/, name)
    }
  })

  test("Escape after q cancels it", () => {
    const vim = open("|ab")
    press(vim, `q${esc}x`)
    assert.equal(vim.recording, undefined)
    assert.equal(vim.buffer.text, "b")
  })

  test("the keys that the editor gives back are not, nor what was typed before them", () => {
    const vim = open("|abcd")
    assert.deepEqual(unhandledText(press(vim, "qax2:xq")), ["2:"])
    assert.equal(held(vim, "a"), "xx")
  })

  test("a paste is typed whole, and closes no bracket when it is played", () => {
    const vim = open("|", [], { autoPairs: () => true })
    press(vim, "qai\x1b[200~f(\n'a\x1b[201~")
    press(vim, `${esc}q`)
    assert.equal(vim.buffer.text, "f(\n'a")
    press(vim, "ggdG@a")
    assert.equal(vim.buffer.text, "f(\n'a")
  })

  test("brackets that are closed while typing are closed again", () => {
    const vim = open("|", [], { autoPairs: () => true })
    press(vim, `qaif(a)${esc}q`)
    assert.equal(vim.buffer.text, "f(a)")
    press(vim, "ggdG@a")
    assert.equal(vim.buffer.text, "f(a)")
  })

  test("an accepted suggestion is, as the text that it put", () => {
    const vim = open("|")
    press(vim, "qaiSELECT cu")
    const { cursor } = vim.buffer
    vim.complete({ start: at(0, 7), end: cursor }, "Customers")
    press(vim, `;${esc}q`)
    assert.equal(vim.buffer.text, "SELECT Customers;")
    press(vim, "ggdG@a")
    assert.equal(vim.buffer.text, "SELECT Customers;")
  })

  test("going back to normal mode without a key is an Escape", () => {
    const vim = open("|ab")
    press(vim, "qaix")
    vim.settle()
    press(vim, "q")
    assert.equal(held(vim, "a"), `ix${esc}`)
  })

  test("in another editor that shares the macros, it goes on", () => {
    const options = { macros: new Macros(), register: new Registers() }
    const one = open("|abc", [], options)
    const two = open("|def", [], options)
    press(one, "qax")
    assert.equal(two.recording, "a")
    press(two, "lq@@")
    assert.match(two.message ?? "", /No macro was played yet/)
    press(one, "@a")
    assert.equal(marked(one), "|c")
    press(two, "@@")
    assert.equal(marked(two), "d|f")
  })
})

describe("what is played", () => {
  test("nothing was played yet, an empty register and a name that there is not are said", () => {
    const vim = open("|ab")
    press(vim, "@@")
    assert.equal(vim.message, "No macro was played yet.")
    press(vim, "@b")
    assert.equal(vim.message, 'The register "b is empty.')
    press(vim, "@!")
    assert.match(vim.message ?? "", /There is no such register/)
    assert.equal(vim.playing, undefined)
  })

  test("a key that is not one of the editor stops it, and is named", () => {
    const vim = open("|abcd", ["ax\rx", "b:q\r"])
    assert.deepEqual(unhandledText(press(vim, "@a")), [])
    assert.equal(vim.buffer.text, "bcd")
    assert.equal(
      vim.message,
      'The macro stopped at the key "Enter": it can only use those of the editor.',
    )
    assert.deepEqual(unhandledText(press(vim, "@b")), [])
    assert.match(vim.message ?? "", /stopped at the key ":"/)
  })

  test("it follows the keys that the user gave", () => {
    const vim = open("|abcd", ["aQ"], {
      bindings: () => [
        { action: "editor.delete-character", context: "global", modes: ["normal"], chords: ["Q"] },
        { action: "editor.play", context: "global", modes: ["normal"], chords: ["@"] },
      ],
    })
    press(vim, "3@a")
    assert.equal(vim.buffer.text, "d")
  })

  test("the clipboard is played as a text", () => {
    const vim = open("|abcd", [], { readClipboard: () => "xx" })
    press(vim, "@+")
    assert.equal(vim.buffer.text, "cd")
  })

  test("the undo that ends a macro leaves the steps that follow apart", () => {
    const vim = open("|abcdef", ["axxu"])
    press(vim, "@axxu")
    assert.equal(vim.buffer.text, "bcdef")
  })
})

describe("a long macro", () => {
  test("is played by turns, and what is typed meanwhile does nothing", () => {
    const vim = open(`|${"a".repeat(200_000)}`, ["al"])
    press(vim, "150000@a")
    assert.equal(vim.playing, "a")
    const { column } = vim.buffer.cursor
    assert.deepEqual(unhandledText(press(vim, "x:q")), [])
    assert.equal(vim.buffer.cursor.column, column)
    vim.playTurn()
    assert.ok(vim.buffer.cursor.column > column)
  })

  test("a turn is short", () => {
    const vim = open("|ab", ["biab\u001bu@b"])
    press(vim, "@b")
    const limit = timeLimit(200)
    for (let turn = 0; turn < 5; turn++) {
      const start = performance.now()
      vim.playTurn()
      const time = performance.now() - start
      assert.ok(time < limit, `a turn took ${time} ms`)
    }
    assert.equal(vim.playing, "b")
    vim.settle()
  })

  test("settle stops it, and one undo takes back what it did", () => {
    const vim = open(`|${"ab\n".repeat(50_000)}`, ["aix\u001bj0@a"])
    const { text } = vim.buffer
    press(vim, "@a")
    vim.playTurn()
    assert.equal(vim.playing, "a")
    vim.settle()
    assert.equal(vim.playing, undefined)
    assert.equal(vim.mode, "normal")
    assert.notEqual(vim.buffer.text, text)
    press(vim, "u")
    assert.equal(vim.buffer.text, text)
  })

  test("that plays itself without end is stopped, and says so", () => {
    const vim = open("|ab", ["aG0@a"])
    press(vim, "@a")
    playAll(vim)
    assert.equal(vim.message, `The macro stopped after ${maxPlays.toLocaleString("en")} times.`)
    assert.equal(vim.buffer.text, "ab")
  })

  test("so are two that play each other, and an empty count", () => {
    const vim = open("|ab", ["a@b0", "b@a0"])
    press(vim, "@a")
    playAll(vim)
    assert.match(vim.message ?? "", /The macro stopped after/)
    press(vim, "999999999@a")
    playAll(vim)
    assert.match(vim.message ?? "", /The macro stopped after/)
  })
})

test("q and @ are characters in insert mode", () => {
  const vim = open("|ab")
  press(vim, `iq@${esc}`)
  assert.equal(vim.buffer.text, "q@ab")
})
