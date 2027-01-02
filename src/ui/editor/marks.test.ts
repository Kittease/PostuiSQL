import assert from "node:assert/strict"
import { describe, test } from "node:test"
import {
  type BuffersCase,
  backCases,
  buffersCases,
  firstBuffer,
  followCases,
  jumpCases,
  type MarkCase,
  macroCases,
  motionCases,
  secondBuffer,
  undoCases,
} from "../../../test/fixtures/vim-marks.ts"
import type { Position } from "./buffer.ts"
import { Macros } from "./macros.ts"
import { Registers } from "./registers.ts"
import { LastChange } from "./repeat.ts"
import { at, editorAt, press } from "./testing.ts"
import type { Vim, VimOptions } from "./vim.ts"

function cursorOf(text: string): Position {
  const before = text.slice(0, text.indexOf("|")).split("\n")
  return at(before.length - 1, Array.from(before.at(-1) ?? "").length)
}

/** An editor whose cursor is at `|`. */
function open(text: string, options: VimOptions = {}): Vim {
  return editorAt(text.replace("|", ""), cursorOf(text), options)
}

/** The text with `|` at the cursor. */
function marked({ buffer }: Vim): string {
  const offset = buffer.offsetAt(buffer.cursor)
  return `${buffer.text.slice(0, offset)}|${buffer.text.slice(offset)}`
}

/** The marks that a case is about, as it writes them. */
function marksOf({ buffer }: Vim): string {
  return ["a", "b", "A", "'"]
    .flatMap((name) => {
      const mark = buffer.mark(name)
      return mark === undefined ? [] : [`${name}${mark.line + 1}:${mark.column + 1}`]
    })
    .join(" ")
}

function vimTests(cases: readonly MarkCase[]): void {
  for (const [keys, before, after, marks, why] of cases) {
    test(`${JSON.stringify(keys)} on ${JSON.stringify(before)}: ${why}`, () => {
      const vim = open(before)
      press(vim, keys.replaceAll(" ", ""))
      assert.deepEqual([marked(vim), marksOf(vim)], [after, marks])
      assert.equal(vim.mode, "normal")
      assert.equal(vim.pending, "")
    })
  }
}

/** Two editors that share their registers and their capital marks, as the buffers of the app do. */
class TwoEditors {
  readonly editors: readonly [Vim, Vim]
  /** The one on the screen. */
  current: Vim

  constructor() {
    const options: VimOptions = {
      register: new Registers(),
      macros: new Macros(),
      lastChange: new LastChange(),
      withMark: (name, show) => {
        const found = this.editors.find(({ buffer }) => buffer.mark(name) !== undefined)
        if (show && found !== undefined) {
          this.current = found
        }
        return found
      },
    }
    this.editors = [open(firstBuffer, options), open(secondBuffer, options)]
    this.current = this.editors[0]
  }

  /** Types keys in the editor on the screen, and plays what is left of a macro. */
  type(keys: string): void {
    for (const key of Array.from(keys.replaceAll(" ", ""))) {
      press(this.current, key)
      while (this.current.playing !== undefined) {
        this.current.playTurn()
      }
    }
  }

  texts(): string[] {
    return this.editors.map((vim) => (vim === this.current ? marked(vim) : vim.buffer.text))
  }
}

function buffersTests(cases: readonly BuffersCase[]): void {
  for (const [first, second, given, after, why] of cases) {
    const from = given.length === 0 ? "" : ` with ${JSON.stringify(given)}`
    test(`${JSON.stringify(first)}, then ${JSON.stringify(second)}${from}: ${why}`, () => {
      const two = new TwoEditors()
      for (const register of given) {
        two.current.register.record(register.charAt(0), register.slice(1))
      }
      two.type(first)
      two.current = two.editors[1]
      two.type(second)
      assert.deepEqual(two.texts(), after)
      assert.equal(two.current.mode, "normal")
      assert.equal(two.current.pending, "")
    })
  }
}

describe("marks set and gone to, as in vim 9.1", () => vimTests(jumpCases))
describe("the place before the last jump, as in vim 9.1", () => vimTests(backCases))
describe("marks as motions, as in vim 9.1", () => vimTests(motionCases))
describe("marks when the text changes, as in vim 9.1", () => vimTests(followCases))
describe("marks and undo, as in vim 9.1", () => vimTests(undoCases))
describe("capital marks of another buffer, as in vim 9.1", () => buffersTests(buffersCases))
describe("marks in macros, as in vim 9.1", () => buffersTests(macroCases))

describe("what the editor says", () => {
  for (const [keys, text, message] of [
    ["'a", "a|b", 'The mark "a" is not set.'],
    ["`B", "a|b", 'The mark "B" is not set.'],
    ["d'a", "a|b", 'The mark "a" is not set in this buffer.'],
    ["jmAdd'A", "a|b\ncd", 'The line of the mark "A" is gone.'],
  ] as const) {
    test(`${keys}: ${message}`, () => {
      const vim = open(text)
      press(vim, keys)
      assert.equal(vim.message, message)
    })
  }

  test("a name that no mark has is refused", () => {
    for (const keys of ["m1", "'1", "`é", "m "]) {
      const vim = open("a|b")
      press(vim, keys)
      assert.match(vim.message ?? "", /letter/, keys)
      assert.equal(marked(vim), "a|b")
    }
  })

  test("the keys typed so far are shown until the name comes", () => {
    const vim = open("a|b")
    press(vim, "m")
    assert.equal(vim.pending, "m")
    press(vim, "a")
    assert.equal(vim.pending, "")
    press(vim, "d'")
    assert.equal(vim.pending, "d'")
    press(vim, "\x1b")
    assert.equal(vim.pending, "")
    assert.equal(marked(vim), "a|b")
  })
})

test("the buffer that is arrived in goes back to where its cursor was", () => {
  // vim forgets the cursor of a buffer that it leaves, and goes back to the line 1.
  const two = new TwoEditors()
  two.type("mAG")
  two.current = two.editors[1]
  two.type("'A")
  assert.equal(two.texts()[0], "a1\n|a2\na3\na4\na5")
  two.type("``")
  assert.equal(two.texts()[0], "a1\na2\na3\na4\n|a5")
})

test("nothing is kept for a buffer before a mark is set", () => {
  const one = open("a|b")
  const other = open("c|d")
  press(one, "ix\x1b")
  assert.equal(one.buffer.marks, other.buffer.marks)
})
