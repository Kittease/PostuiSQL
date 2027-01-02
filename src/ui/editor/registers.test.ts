import assert from "node:assert/strict"
import { describe, test } from "node:test"
import {
  addCases,
  blackHoleCases,
  countCases,
  deleteCases,
  insertCases,
  putCases,
  type RegisterCase,
  repeatedCases,
  selectionCases,
  yankCases,
} from "../../../test/fixtures/vim-registers.ts"
import type { Position } from "./buffer.ts"
import { fromPlainText, isRegister, plainTextOf, Registers, registerNames } from "./registers.ts"
import { LastChange } from "./repeat.ts"
import { at, editorAt, esc, press, unhandledText } from "./testing.ts"
import type { Vim, VimOptions } from "./vim.ts"

const ctrlR = "\x12"

function cursorOf(text: string): Position {
  const before = text.slice(0, text.indexOf("|")).split("\n")
  return at(before.length - 1, Array.from(before.at(-1) ?? "").length)
}

/** The text with `|` at the cursor. */
function marked({ buffer }: Vim): string {
  const offset = buffer.offsetAt(buffer.cursor)
  return `${buffer.text.slice(0, offset)}|${buffer.text.slice(offset)}`
}

/** The registers that hold something, as the cases have them: that of the clipboard is not in vim's. */
function held(registers: Registers): string[] {
  return Array.from('"0123456789-ab').flatMap((name) => {
    const taken = registers.get(name)
    return taken === undefined ? [] : [`${name}${plainTextOf(taken)}`]
  })
}

function vimTests(cases: readonly RegisterCase[]): void {
  for (const [keys, before, after, registers, why] of cases) {
    test(`${JSON.stringify(keys)} on ${JSON.stringify(before)}: ${why}`, () => {
      const vim = editorAt(before.replace("|", ""), cursorOf(before))
      press(vim, keys.replaceAll(" ", ""))
      assert.equal(marked(vim), after)
      assert.equal(vim.mode, "normal")
      assert.deepEqual(held(vim.register), registers)
      assert.equal(vim.pending, "")
    })
  }
}

describe("what is yanked, as in vim 9.1", () => vimTests(yankCases))
describe("what is added to a register, as in vim 9.1", () => vimTests(addCases))
describe("what is deleted, as in vim 9.1", () => vimTests(deleteCases))
describe("what is thrown away, as in vim 9.1", () => vimTests(blackHoleCases))
describe("what is put, as in vim 9.1", () => vimTests(putCases))
describe("counts and names, as in vim 9.1", () => vimTests(countCases))
describe("registers of a selection, as in vim 9.1", () => vimTests(selectionCases))
describe("registers of a repeated change, as in vim 9.1", () => vimTests(repeatedCases))
describe("registers in insert mode, as in vim 9.1", () => vimTests(insertCases))

test("the names of the registers", () => {
  for (const name of [...registerNames, "_", "*", "A", "Z"]) {
    assert.ok(isRegister(name), name)
  }
  for (const name of ["", "!", ".", "/", ":", "%", "#", "=", "~", "é", "ab", " "]) {
    assert.ok(!isRegister(name), name)
  }
})

test("registers hold nothing, whatever their name, until one is used", () => {
  const registers = new Registers()
  for (const name of registerNames) {
    assert.equal(registers.get(name), undefined)
  }
  assert.equal(registers.plainText, "")
})

test("a text of another program is lines when it ends with a break", () => {
  assert.deepEqual(fromPlainText("a\nb\n"), { text: "a\nb", mode: "line" })
  assert.deepEqual(fromPlainText("a\nb"), { text: "a\nb", mode: "character" })
  assert.deepEqual(fromPlainText("\n"), { text: "", mode: "line" })
})

/** An editor whose clipboard is a variable, and what was written to it. */
function withClipboard(text: string, held: string, cursor?: Position) {
  const clipboard = { text: held, written: [] as string[], reads: 0 }
  const options: VimOptions = {
    clipboard: {
      write: async (copied) => {
        clipboard.written.push(copied)
        clipboard.text = copied
      },
    },
    readClipboard: () => {
      clipboard.reads++
      return clipboard.text
    },
  }
  return { vim: editorAt(text, cursor, options), clipboard }
}

describe("the clipboard", () => {
  for (const name of ["+", "*"]) {
    test(`"${name} gives what another program copied`, () => {
      const { vim } = withClipboard("ab", "x\r\ny")
      press(vim, `"${name}p`)
      assert.equal(vim.buffer.text, "ax\nyb")
    })

    test(`"${name} copies what is yanked and deleted`, () => {
      const { vim, clipboard } = withClipboard("one two\nthree", "")
      press(vim, `"${name}yw"${name}dd`)
      assert.deepEqual(clipboard.written, ["one ", "one two\n"])
      press(vim, `"${name}p`)
      assert.equal(vim.buffer.text, "three\none two")
    })
  }

  test("whole lines of another program are put as lines", () => {
    const { vim } = withClipboard("ab\nc", "x\ny\n")
    press(vim, `"+p`)
    assert.equal(vim.buffer.text, "ab\nx\ny\nc")
  })

  test("without a name, a yank is copied and a deletion is not, as before", () => {
    const { vim, clipboard } = withClipboard("one two\nthree", "")
    press(vim, `yw""ywdw"ayy"add"_yy`)
    assert.deepEqual(clipboard.written, ["one ", "one "])
  })

  test("p does not read it: it puts what was taken last here", () => {
    const { vim, clipboard } = withClipboard("ab", "other")
    press(vim, "xp")
    assert.equal(vim.buffer.text, "ba")
    assert.equal(clipboard.reads, 0)
  })

  test("Ctrl+r + types it, and . types that text again", () => {
    const { vim, clipboard } = withClipboard("a\nb", "x")
    press(vim, `A${ctrlR}+${esc}`)
    clipboard.text = "y"
    press(vim, "j.")
    assert.equal(vim.buffer.text, "ax\nbx")
  })

  test('. after "+p puts what the clipboard has then', () => {
    const { vim, clipboard } = withClipboard("", "x")
    press(vim, `"+p`)
    clipboard.text = "y"
    press(vim, ".")
    assert.equal(vim.buffer.text, "xy")
  })

  test("when it cannot be read, a message says why and nothing changes", () => {
    const vim = editorAt("ab", at(0, 0), {
      readClipboard: () => {
        throw new Error("Do this.")
      },
    })
    press(vim, `"+p`)
    assert.equal(vim.message, "The clipboard was not read. Do this.")
    assert.equal(vim.buffer.text, "ab")
    press(vim, `A${ctrlR}+`)
    assert.equal(vim.message, "The clipboard was not read. Do this.")
    assert.equal(vim.mode, "insert")
  })

  test("an empty one says so", () => {
    const { vim } = withClipboard("ab", "")
    press(vim, `"+p`)
    assert.equal(vim.message, 'The register "+ is empty.')
  })
})

describe("what the user is told", () => {
  test("the keys typed so far", () => {
    const vim = editorAt("a b c d")
    for (const [key, pending] of [
      ['"', '"'],
      ["a", '"a'],
      ["2", '"a2'],
      ["d", '"a2d'],
      ["3", '"a2d3'],
      ["w", ""],
    ] as const) {
      press(vim, key)
      assert.equal(vim.pending, pending)
    }
    press(vim, `3"b"`)
    assert.equal(vim.pending, '3"b"')
    press(vim, esc)
    assert.equal(vim.pending, "")
    press(vim, `i${ctrlR}`)
    assert.equal(vim.pending, "ctrl+r")
  })

  test("a register that is empty, and a name that none has", () => {
    const vim = editorAt("ab")
    press(vim, `"qp`)
    assert.equal(vim.message, 'The register "q is empty.')
    press(vim, `"%`)
    assert.match(vim.message ?? "", /There is no such register/)
    press(vim, `i${ctrlR}=`)
    assert.match(vim.message ?? "", /There is no such register/)
    assert.equal(vim.mode, "insert")
  })

  test("a plain p on an empty register stays silent, as before", () => {
    const vim = editorAt("ab")
    press(vim, "p")
    assert.equal(vim.message, undefined)
  })
})

test("a key that means nothing after a name is not given to the app", () => {
  const vim = editorAt("ab")
  assert.deepEqual(unhandledText(press(vim, `"a!`)), [])
  assert.deepEqual(unhandledText(press(vim, `"\r`)), [])
  assert.equal(vim.pending, "")
  assert.deepEqual(unhandledText(press(vim, "!")), ["!"])
})

test("a paste while a name is waited for is the text that was pasted", () => {
  const vim = editorAt("")
  press(vim, `i${ctrlR}`)
  press(vim, "\x1b[200~a\x1b[201~")
  assert.equal(vim.buffer.text, "a")
  assert.equal(vim.pending, "")
})

test("two editors that share the registers and the last change", () => {
  const register = new Registers()
  const lastChange = new LastChange()
  const one = editorAt("a\nb", at(0, 0), { register, lastChange })
  const two = editorAt("x", at(0, 0), { register, lastChange })
  press(one, `"qyy`)
  press(two, `"qp.`)
  assert.equal(two.buffer.text, "x\na\na")
})
