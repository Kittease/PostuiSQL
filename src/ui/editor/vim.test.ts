import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { parseKeys } from "../keymap/keys.ts"
import { type Position, TextBuffer } from "./buffer.ts"
import { at, editorAt, esc, press, unhandledText } from "./testing.ts"
import { Vim, type VimCommand, vimCommands } from "./vim.ts"

const enter = "\r"
const backspace = "\x7f"
const del = "\x1b[3~"
const arrow = { up: "\x1b[A", down: "\x1b[B", right: "\x1b[C", left: "\x1b[D" }
const home = "\x1b[H"
const end = "\x1b[F"

type MotionCase = [keys: string, from: Position, to: Position, why: string]

/** Presses keys in normal mode from a place in `text`, and checks where the cursor ends. */
function motionTests(text: string, cases: readonly MotionCase[]): void {
  for (const [keys, from, to, why] of cases) {
    test(`${keys} from ${from.line}:${from.column}: ${why}`, () => {
      const vim = editorAt(text, from)
      press(vim, keys)
      assert.deepEqual(vim.buffer.cursor, to)
      assert.equal(vim.mode, "normal")
      assert.equal(vim.buffer.text, text)
    })
  }
}

describe("h and l", () => {
  motionTests("select\n\n漢👩‍💻e\u0301x", [
    ["h", at(0, 3), at(0, 2), "one character left"],
    ["3h", at(0, 5), at(0, 2), "as many as the count"],
    ["h", at(2, 0), at(2, 0), "stops at the start of the line"],
    ["9h", at(0, 2), at(0, 0), "a large count stops there too"],
    ["l", at(0, 3), at(0, 4), "one character right"],
    ["3l", at(0, 1), at(0, 4), "as many as the count"],
    ["l", at(0, 5), at(0, 5), "stops on the last character"],
    ["9l", at(0, 2), at(0, 5), "a large count stops there too"],
    ["l", at(1, 0), at(1, 0), "stays on an empty line"],
    ["2l", at(2, 0), at(2, 2), "wide and joined characters count as one"],
  ])
})

describe("j and k", () => {
  motionTests("one\ntwo\nthree\nfour", [
    ["j", at(0, 1), at(1, 1), "one line down"],
    ["3j", at(0, 1), at(3, 1), "as many as the count"],
    ["9j", at(1, 0), at(3, 0), "a large count stops on the last line"],
    ["j", at(3, 2), at(3, 2), "stays on the last line"],
    ["k", at(3, 1), at(2, 1), "one line up"],
    ["2k", at(3, 1), at(1, 1), "as many as the count"],
    ["9k", at(2, 0), at(0, 0), "a large count stops on the first line"],
    ["k", at(0, 2), at(0, 2), "stays on the first line"],
    ["10k", at(3, 0), at(0, 0), "0 is a digit after another digit"],
  ])

  const uneven = "a long line\nab\n\nanother line"

  test("the column is remembered across shorter lines", () => {
    const vim = editorAt(uneven, at(0, 7))
    const columns = ["j", "j", "j", "k", "k", "k"].map((key) => {
      press(vim, key)
      return vim.buffer.cursor.column
    })
    assert.deepEqual(columns, [1, 0, 7, 0, 1, 7])
  })

  test("after $ they follow the end of each line", () => {
    const vim = editorAt(uneven)
    press(vim, "$jj")
    assert.deepEqual(vim.buffer.cursor, at(2, 0))
    press(vim, "j")
    assert.deepEqual(vim.buffer.cursor, at(3, 11))
  })

  test("another motion sets a new column", () => {
    const vim = editorAt(uneven, at(0, 7))
    press(vim, "jhjj")
    assert.deepEqual(vim.buffer.cursor, at(3, 0))
  })

  test("typing sets a new column", () => {
    const vim = editorAt(uneven, at(0, 7))
    press(vim, `jixy${esc}jj`)
    assert.deepEqual(vim.buffer.cursor, at(3, 2))
  })

  test("a cursor moved by something else sets a new column", () => {
    const vim = editorAt(uneven, at(0, 7))
    press(vim, "j")
    vim.moveTo(at(1, 1))
    press(vim, "jj")
    assert.deepEqual(vim.buffer.cursor, at(3, 1))
  })

  test("they go straight down on the screen under wide characters", () => {
    const vim = editorAt("漢字漢字\nabcdefgh", at(0, 2))
    press(vim, "j")
    assert.deepEqual(vim.buffer.cursor, at(1, 4))
    press(vim, "lk")
    assert.deepEqual(vim.buffer.cursor, at(0, 2))
  })
})

describe("w, b and e", () => {
  const text = "SELECT o.id, été\n\n  FROM x;  "
  motionTests(text, [
    ["w", at(0, 0), at(0, 7), "the next word"],
    ["2w", at(0, 0), at(0, 8), "symbols are words of their own"],
    ["w", at(0, 11), at(0, 13), "blanks are skipped"],
    ["w", at(0, 13), at(1, 0), "an empty line is a word"],
    ["w", at(1, 0), at(2, 2), "the indent of a line is skipped"],
    ["7w", at(0, 0), at(2, 2), "the count crosses lines"],
    ["w", at(2, 8), at(2, 10), "without a next word, the last character"],
    ["99w", at(0, 0), at(2, 10), "a large count stops there too"],
    ["b", at(0, 9), at(0, 8), "the word before"],
    ["b", at(0, 4), at(0, 0), "the start of the word first"],
    ["3b", at(0, 13), at(0, 8), "as many as the count"],
    ["b", at(2, 2), at(1, 0), "an empty line is a word"],
    ["b", at(1, 0), at(0, 13), "the last word of the line above"],
    ["b", at(0, 0), at(0, 0), "stays at the start of the text"],
    ["99b", at(2, 5), at(0, 0), "a large count stops there too"],
    ["e", at(0, 0), at(0, 5), "the end of the word"],
    ["e", at(0, 5), at(0, 7), "the end of the next word"],
    ["3e", at(0, 0), at(0, 8), "as many as the count"],
    ["e", at(0, 15), at(2, 5), "an empty line is not a word"],
    ["e", at(2, 8), at(2, 10), "without a next word, the last character"],
    ["99e", at(0, 0), at(2, 10), "a large count stops there too"],
  ])

  motionTests("", [
    ["w", at(0, 0), at(0, 0), "stays in an empty text"],
    ["b", at(0, 0), at(0, 0), "stays in an empty text"],
    ["e", at(0, 0), at(0, 0), "stays in an empty text"],
  ])

  motionTests("  ab", [["b", at(0, 2), at(0, 0), "without a word before, the start of the text"]])
})

describe("0, ^ and $", () => {
  motionTests("  from x\n\n   \nend", [
    ["0", at(0, 5), at(0, 0), "the first column"],
    ["0", at(1, 0), at(1, 0), "stays on an empty line"],
    ["^", at(0, 7), at(0, 2), "the first character after the indent"],
    ["^", at(0, 0), at(0, 2), "forward too"],
    ["3^", at(0, 7), at(0, 2), "the count changes nothing"],
    ["^", at(1, 0), at(1, 0), "stays on an empty line"],
    ["^", at(2, 0), at(2, 2), "the last blank of a blank line"],
    ["$", at(0, 0), at(0, 7), "the last character"],
    ["$", at(1, 0), at(1, 0), "stays on an empty line"],
    ["3$", at(0, 0), at(2, 2), "with a count, the end of a line below"],
    ["9$", at(0, 0), at(3, 2), "a large count stops on the last line"],
  ])
})

describe("gg and G", () => {
  motionTests("one\n  two\nthree\n  four", [
    ["gg", at(3, 4), at(0, 0), "the first line"],
    ["2gg", at(3, 4), at(1, 2), "the line of the count, after its indent"],
    ["99gg", at(0, 0), at(3, 2), "a large count stops on the last line"],
    ["G", at(0, 1), at(3, 2), "the last line, after its indent"],
    ["1G", at(3, 4), at(0, 0), "a count of one is the first line"],
    ["3G", at(0, 2), at(2, 0), "the line of the count"],
    ["99G", at(0, 0), at(3, 2), "a large count stops on the last line"],
    ["gg", at(0, 2), at(0, 0), "goes to the start even on the first line"],
  ])
})

describe("{ and }", () => {
  // Blocks on lines 0-1, 4 and 6-7.
  motionTests("a\nb\n\n\nccc\n\ndd\nee", [
    ["}", at(0, 0), at(2, 0), "the empty line after the block"],
    ["}", at(2, 0), at(5, 0), "from an empty line, past the next block"],
    ["2}", at(0, 0), at(5, 0), "as many blocks as the count"],
    ["}", at(6, 0), at(7, 1), "after the last block, the last character"],
    ["}", at(7, 1), at(7, 1), "stays at the end of the text"],
    ["9}", at(0, 0), at(0, 0), "stays when there are not that many blocks"],
    ["{", at(7, 1), at(5, 0), "the empty line before the block"],
    ["{", at(5, 0), at(3, 0), "from an empty line, past the block before"],
    ["2{", at(7, 0), at(3, 0), "as many blocks as the count"],
    ["{", at(1, 0), at(0, 0), "before the first block, the start of the text"],
    ["{", at(0, 0), at(0, 0), "stays at the start of the text"],
    ["9{", at(7, 1), at(7, 1), "stays when there are not that many blocks"],
  ])

  motionTests("a\n  \nb\n", [
    ["}", at(0, 0), at(3, 0), "a line of blanks does not separate blocks"],
  ])
})

describe("insert mode", () => {
  const entries: [key: string, text: string, cursor: Position][] = [
    ["i", "  aXYb\nc", at(0, 4)],
    ["a", "  abXY\nc", at(0, 5)],
    ["I", "  XYab\nc", at(0, 3)],
    ["A", "  abXY\nc", at(0, 5)],
    ["o", "  ab\nXY\nc", at(1, 1)],
    ["O", "XY\n  ab\nc", at(0, 1)],
  ]
  for (const [key, text, cursor] of entries) {
    test(`${key} opens it, Escape leaves it, and the whole is one undo step`, () => {
      const vim = editorAt("  ab\nc", at(0, 3))
      press(vim, key)
      assert.equal(vim.mode, "insert")
      press(vim, "XY")
      press(vim, esc)
      assert.equal(vim.mode, "normal")
      assert.equal(vim.buffer.text, text)
      assert.deepEqual(vim.buffer.cursor, cursor)

      assert.equal(vim.buffer.undo(), true)
      assert.equal(vim.buffer.text, "  ab\nc")
      assert.deepEqual(vim.buffer.cursor, at(0, 3))
      assert.equal(vim.buffer.undo(), false)
      assert.equal(vim.buffer.redo(), true)
      assert.equal(vim.buffer.text, text)
      assert.deepEqual(vim.buffer.cursor, cursor)
    })
  }

  for (const key of ["i", "a", "I", "A", "o", "O"]) {
    test(`${key} works in an empty text`, () => {
      const vim = editorAt("")
      press(vim, `${key}x`)
      assert.equal(vim.buffer.text.trim(), "x")
    })
  }

  test("I goes after the blanks of a blank line", () => {
    const vim = editorAt("  ")
    press(vim, "Ix")
    assert.equal(vim.buffer.text, "  x")
  })

  test("without typed text there is no undo step, and the cursor moves back", () => {
    const vim = editorAt("abc", at(0, 1))
    press(vim, `i${esc}`)
    assert.deepEqual(vim.buffer.cursor, at(0, 0))
    press(vim, `i${esc}`)
    assert.deepEqual(vim.buffer.cursor, at(0, 0))
    assert.equal(vim.buffer.undo(), false)
  })

  test("two sessions are two undo steps", () => {
    const vim = editorAt("")
    press(vim, `ione${esc}`)
    press(vim, `a two${esc}`)
    vim.buffer.undo()
    assert.equal(vim.buffer.text, "one")
    vim.buffer.undo()
    assert.equal(vim.buffer.text, "")
  })

  test("keys that are commands elsewhere are text", () => {
    const vim = editorAt("")
    press(vim, "i5j 0gg$ é漢V")
    assert.equal(vim.buffer.text, "5j 0gg$ é漢V")
    assert.equal(vim.pending, "")
  })

  test("a capital letter from a terminal that reports Shift is a capital", () => {
    const vim = editorAt("")
    press(vim, "i\x1b[97;2u")
    assert.equal(vim.buffer.text, "A")
  })

  test("Enter, Backspace and Delete edit, in the same undo step", () => {
    const vim = editorAt("ab\ncd", at(0, 1))
    press(vim, `i${enter}x${backspace}${backspace}${backspace}${del}${del}`)
    assert.equal(vim.buffer.text, "cd")
    press(vim, esc)
    vim.buffer.undo()
    assert.equal(vim.buffer.text, "ab\ncd")
  })

  test("Backspace joins lines and does nothing at the start of the text", () => {
    const vim = editorAt("ab\ncd", at(1, 0))
    press(vim, `i${backspace}`)
    assert.equal(vim.buffer.text, "abcd")
    assert.deepEqual(vim.buffer.cursor, at(0, 2))
    press(vim, `${home}${backspace}`)
    assert.equal(vim.buffer.text, "abcd")
  })

  test("Delete does nothing at the end of the text", () => {
    const vim = editorAt("ab")
    press(vim, `A${del}`)
    assert.equal(vim.buffer.text, "ab")
  })

  test("a paste arrives whole, line breaks included", () => {
    const vim = editorAt("()")
    press(vim, "a\x1b[200~SELECT 1,\r\n\tjj\x1b[201~")
    assert.equal(vim.buffer.text, "(SELECT 1,\n\tjj)")
    press(vim, esc)
    vim.buffer.undo()
    assert.equal(vim.buffer.text, "()")
  })

  test("arrows, Home and End move, after the last character too", () => {
    const vim = editorAt("abc\nde")
    const places: [string, Position][] = [
      [end, at(0, 3)],
      [arrow.right, at(0, 3)],
      [arrow.down, at(1, 2)],
      [arrow.left, at(1, 1)],
      [arrow.up, at(0, 1)],
      [home, at(0, 0)],
    ]
    press(vim, "i")
    for (const [key, place] of places) {
      press(vim, key)
      assert.deepEqual(vim.buffer.cursor, place)
    }
    assert.equal(vim.mode, "insert")
  })

  test("moving starts another undo step", () => {
    const vim = editorAt("")
    press(vim, `iac${arrow.left}b${esc}`)
    assert.equal(vim.buffer.text, "abc")
    vim.buffer.undo()
    assert.equal(vim.buffer.text, "ac")
    vim.buffer.undo()
    assert.equal(vim.buffer.text, "")
  })

  test("keys that neither type nor edit are unhandled", () => {
    const vim = editorAt("")
    press(vim, "i")
    // Tab, Ctrl+N, Ctrl+Space and Alt+X.
    const results = press(vim, "\t\x0e\x00\x1b[120;3u")
    assert.deepEqual(unhandledText(results), ["tab", "n", " ", "x"])
    assert.equal(vim.mode, "insert")
    assert.equal(vim.buffer.text, "")
  })
})

describe("visual mode", () => {
  test("v selects characters and motions extend the selection", () => {
    const vim = editorAt("select id\nfrom t")
    press(vim, "wv")
    assert.equal(vim.mode, "visual")
    assert.deepEqual(vim.buffer.selection, { mode: "character", start: at(0, 7), end: at(0, 8) })
    press(vim, "2l")
    assert.deepEqual(vim.buffer.cursor, at(0, 9))
    press(vim, "j0")
    assert.deepEqual(vim.buffer.selection, { mode: "character", start: at(0, 7), end: at(1, 1) })
    press(vim, "gg")
    assert.deepEqual(vim.buffer.selection, { mode: "character", start: at(0, 0), end: at(0, 8) })
  })

  test("$ takes the line break with it", () => {
    const vim = editorAt("ab\ncd")
    press(vim, "v$")
    const { selection } = vim.buffer
    assert.ok(selection)
    assert.equal(vim.buffer.textIn(selection), "ab\n")
  })

  test("V selects whole lines, with counts", () => {
    const vim = editorAt("one\ntwo\nthree\nfour", at(1, 1))
    press(vim, "V2j")
    assert.equal(vim.mode, "visual")
    assert.deepEqual(vim.buffer.selection, { mode: "line", start: at(1, 0), end: at(3, 4) })
  })

  test("v and V change what is selected, and the same key leaves", () => {
    const vim = editorAt("one\ntwo")
    press(vim, "vl")
    press(vim, "V")
    assert.deepEqual(vim.buffer.selection, { mode: "line", start: at(0, 0), end: at(0, 3) })
    press(vim, "v")
    assert.deepEqual(vim.buffer.selection, { mode: "character", start: at(0, 0), end: at(0, 2) })
    press(vim, "v")
    assert.equal(vim.mode, "normal")
    assert.equal(vim.buffer.selection, undefined)
    press(vim, "VV")
    assert.equal(vim.mode, "normal")
  })

  test("Escape drops the selection and puts the cursor back on a character", () => {
    const vim = editorAt("one\ntwo")
    press(vim, `v$`)
    assert.deepEqual(vim.buffer.cursor, at(0, 3))
    press(vim, esc)
    assert.equal(vim.mode, "normal")
    assert.equal(vim.buffer.selection, undefined)
    assert.deepEqual(vim.buffer.cursor, at(0, 2))
  })

  test("the insert keys are not visual commands", () => {
    const vim = editorAt("one")
    press(vim, "v")
    assert.deepEqual(unhandledText(press(vim, "IAoO")), ["I", "A", "o", "O"])
    // These two start a text object.
    for (const key of ["i", "a"]) {
      assert.deepEqual(unhandledText(press(vim, key)), [])
      assert.equal(vim.pending, key)
      press(vim, esc)
      assert.equal(vim.mode, "visual")
    }
    assert.equal(vim.buffer.text, "one")
  })
})

describe("keys the editor does not use", () => {
  test("an unknown key is unhandled and changes nothing", () => {
    const vim = editorAt("one two", at(0, 2))
    // Enter runs the statement and Ctrl+E opens $EDITOR: the panel's keymap has them.
    assert.deepEqual(unhandledText(press(vim, `Z?${enter}\x05\t`)), ["Z", "?", "enter", "e", "tab"])
    assert.deepEqual(vim.buffer.cursor, at(0, 2))
    assert.equal(vim.buffer.text, "one two")
    assert.equal(vim.mode, "normal")
  })

  test("Enter only cancels a find: given back, it would run the statement", () => {
    for (const keys of ["f", "F", "2t", "T"]) {
      const vim = editorAt("one two", at(0, 2))
      assert.deepEqual(unhandledText(press(vim, `${keys}${enter}`)), [], keys)
      assert.equal(vim.pending, "")
      assert.deepEqual(vim.buffer.cursor, at(0, 2))
    }
  })

  test("an unknown sequence gives back all its keys, count included", () => {
    const vim = editorAt("one\ntwo")
    assert.deepEqual(unhandledText(press(vim, "g1")), ["g1"])
    assert.deepEqual(unhandledText(press(vim, "12gt")), ["12gt"])
    assert.deepEqual(unhandledText(press(vim, "3+")), ["3+"])
    assert.equal(vim.pending, "")
    press(vim, "j")
    assert.deepEqual(vim.buffer.cursor, at(1, 0))
  })

  test("Escape in normal mode is unhandled when nothing is pending", () => {
    assert.deepEqual(unhandledText(press(editorAt("one"), esc)), ["escape"])
  })

  test("a paste in normal mode never acts as commands", () => {
    const vim = editorAt("one")
    assert.deepEqual(unhandledText(press(vim, "\x1b[200~ix\x1b[201~")), ["ix"])
    assert.equal(vim.buffer.text, "one")
  })

  test("a released key does not disturb the pending ones", () => {
    const vim = editorAt("one\ntwo", at(1, 1))
    assert.deepEqual(
      press(vim, "g\x1b[103;1:3ug").map((result) => result.type),
      ["pending", "unhandled", "handled"],
    )
    assert.deepEqual(vim.buffer.cursor, at(0, 0))
  })
})

describe("pending keys", () => {
  test("they are shown until the command runs", () => {
    const vim = editorAt("one\ntwo")
    const shown = ["1", "0", "g", "g"].map((key) => {
      press(vim, key)
      return vim.pending
    })
    assert.deepEqual(shown, ["1", "10", "10g", ""])
  })

  test("Escape cancels them and stays in the mode", () => {
    const vim = editorAt("one\ntwo\nthree")
    press(vim, `2${esc}j`)
    assert.deepEqual(vim.buffer.cursor, at(1, 0))
    press(vim, `vg${esc}`)
    assert.equal(vim.mode, "visual")
    assert.equal(vim.pending, "")
  })

  test("a very long count is capped", () => {
    const vim = editorAt("one\ntwo")
    press(vim, "9".repeat(400))
    assert.equal(vim.pending, "999999999")
    press(vim, "w")
    assert.deepEqual(vim.buffer.cursor, at(1, 2))
  })
})

describe("commands", () => {
  test("each has its own id and a description", () => {
    assert.equal(new Set(vimCommands.map((command) => command.id)).size, vimCommands.length)
    for (const { id, description } of vimCommands) {
      assert.match(id, /^editor\.[a-z-]+$/)
      assert.notEqual(description, "")
    }
  })

  test("no keys are the start of others in the same mode", () => {
    const bound = vimCommands.flatMap(({ bindings }) =>
      bindings.flatMap(({ keys, modes }) =>
        modes.map((mode) => `${mode}: ${parseKeys(keys).join(" ")} `),
      ),
    )
    for (const [index, keys] of bound.entries()) {
      const conflicts = bound.filter((other, at) => at !== index && other.startsWith(keys))
      assert.deepEqual(conflicts, [])
    }
  })

  test("an editor can be given other keys", () => {
    const remapped = vimCommands.map(
      (command): VimCommand =>
        command.id === "editor.bottom"
          ? { ...command, bindings: [{ keys: "g e", modes: ["normal"] }] }
          : command,
    )
    const vim = new Vim(new TextBuffer("one\ntwo"), remapped)
    assert.deepEqual(unhandledText(press(vim, "G")), ["G"])
    press(vim, "ge")
    assert.deepEqual(vim.buffer.cursor, at(1, 0))
  })

  test("an editor follows the keys in force while it is open", () => {
    let keys = "U"
    const vim = editorAt("one", at(0, 0), {
      bindings: () => [
        { action: "editor.delete-character", context: "global", modes: ["normal"], chords: ["x"] },
        { action: "editor.undo", context: "global", modes: ["normal"], chords: [keys] },
        { action: "app.quit", context: "global", modes: ["normal"], chords: ["q"] },
      ],
    })
    press(vim, "x")
    assert.deepEqual(unhandledText(press(vim, "uq")), ["u", "q"])
    press(vim, "U")
    assert.equal(vim.buffer.text, "one")
    keys = "Z"
    assert.deepEqual(unhandledText(press(vim, "xU")), ["U"])
    press(vim, "Z")
    assert.equal(vim.buffer.text, "one")
  })
})

describe("r", () => {
  type ReplaceCase = [
    text: string,
    from: Position,
    keys: string,
    after: string,
    to: Position,
    why: string,
  ]
  const cases: readonly ReplaceCase[] = [
    ["abc", at(0, 1), "rx", "axc", at(0, 1), "the character under the cursor"],
    ["abcd", at(0, 1), "2rx", "axxd", at(0, 2), "as many as the count, up to the last one"],
    ["abc", at(0, 1), "3rx", "abc", at(0, 1), "nothing when the line has fewer"],
    ["", at(0, 0), "rx", "", at(0, 0), "nothing on an empty line"],
    [
      "漢👩‍💻e\u0301x",
      at(0, 0),
      "3ré",
      "éééx",
      at(0, 2),
      "wide and joined characters count as one",
    ],
    ["a,b", at(0, 1), "r ", "a b", at(0, 1), "a space"],
    ["a,b", at(0, 1), "r\t", "a\tb", at(0, 1), "a tab"],
    ["ab", at(0, 0), "r5", "5b", at(0, 0), "a digit is the character, not a count"],
    ["ab", at(0, 0), "r(", "(b", at(0, 0), "a bracket is not closed"],
    ["one two", at(0, 3), "r\r", "one\ntwo", at(1, 0), "Enter breaks the line"],
    ["a---b", at(0, 1), "3r\r", "a\nb", at(1, 0), "one line break for them all"],
    ["one two", at(0, 0), "vllrx", "xxx two", at(0, 0), "each one that is selected"],
    ["one two", at(0, 4), "vbrx", "xxxxxwo", at(0, 0), "selected backwards too"],
    ["one\n\ntwo", at(0, 1), "vjjrx", "oxx\n\nxxo", at(0, 1), "but the line breaks"],
    ["one\ntwo\nsix", at(1, 1), "Vkrx", "xxx\nxxx\nsix", at(0, 0), "whole lines"],
    ["one", at(0, 0), "vlr\r", "one", at(0, 1), "a selection has no use for Enter"],
    ["one", at(0, 0), "drx", "ne", at(0, 0), "an operator is only cancelled by it"],
  ]
  for (const [text, from, keys, after, to, why] of cases) {
    test(`${JSON.stringify(keys)} in ${JSON.stringify(text)}: ${why}`, () => {
      const vim = editorAt(text, from)
      press(vim, keys)
      assert.deepEqual([vim.buffer.text, vim.buffer.cursor, vim.mode], [after, to, "normal"])
      assert.equal(vim.pending, "")
      if (after !== text) {
        press(vim, "u")
        assert.equal(vim.buffer.text, text)
        press(vim, "\x12")
        assert.equal(vim.buffer.text, after)
      }
    })
  }

  test("waits for the character, and Escape forgets it", () => {
    const vim = editorAt("abc")
    assert.deepEqual(press(vim, "2r"), [{ type: "pending" }, { type: "pending" }])
    assert.equal(vim.pending, "2r")
    press(vim, esc)
    assert.deepEqual([vim.pending, vim.buffer.text], ["", "abc"])
    press(vim, `vr${esc}`)
    assert.equal(vim.mode, "visual")
  })

  test("leaves the register as it is", () => {
    const vim = editorAt("abc")
    press(vim, "xrxp")
    assert.equal(vim.buffer.text, "xac")
  })
})

describe("scrolling", () => {
  test("is asked for in lines, with the count, in every mode", () => {
    const asked: number[] = []
    const vim = editorAt("one", at(0, 0), { scroll: (distance) => asked.push(distance) })
    const [down, up] = ["\x18\x05", "\x19"]
    press(vim, `${down}${up}`)
    press(vim, `3${down}12${up}v${down}${esc}i${down}${up}`)
    assert.deepEqual(asked, [1, -1, 3, -12, 1, 1, -1])
    assert.deepEqual([vim.buffer.text, vim.mode], ["one", "insert"])
    // The first key of the sequence alone does not take the text that follows.
    press(vim, "\x18a")
    assert.equal(vim.buffer.text, "aone")
  })
})

describe("settle", () => {
  for (const [name, keys] of [
    ["insert mode", "i"],
    ["visual mode", "v"],
    ["a selection of lines", "V"],
    ["an operator", "2d"],
    ["a sequence", "3g"],
    ["a find", "f"],
    ["a search", "/tw"],
  ] as const) {
    test(`leaves ${name}`, () => {
      const vim = editorAt("one two", at(0, 2))
      press(vim, keys)
      vim.settle()
      const { mode, pending, prompt, buffer } = vim
      assert.deepEqual(
        [mode, pending, prompt, buffer.selection],
        ["normal", "", undefined, undefined],
      )
      press(vim, "x")
      assert.equal(buffer.text.length, 6)
    })
  }

  test("ends the undo step of the insertion", () => {
    const vim = editorAt("")
    press(vim, "ione")
    vim.settle()
    press(vim, "atwo")
    vim.settle()
    vim.undo()
    assert.equal(vim.buffer.text, "one")
  })
})

test("another text in place of the whole one is one undo step, and the cursor stays", () => {
  const vim = editorAt("one\ntwo\nthree", at(1, 2))
  vim.replaceText("ONE\r\nTWO\r\nTHREE")
  assert.equal(vim.buffer.text, "ONE\nTWO\nTHREE")
  assert.deepEqual(vim.buffer.cursor, at(1, 2))
  vim.undo()
  assert.equal(vim.buffer.text, "one\ntwo\nthree")
  assert.deepEqual(vim.buffer.cursor, at(1, 2))
  vim.replaceText("")
  assert.deepEqual(vim.buffer.cursor, at(0, 0))
})
