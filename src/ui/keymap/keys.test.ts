import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createKeyReader } from "tui"
import { chordOf, displayKeys, formatKeys, isPrintable, parseKeys, typedText } from "./keys.ts"

/** The chords of the bytes a terminal sends. */
function chords(bytes: string): (string | null)[] {
  return createKeyReader({ escapeDelay: 0 }).read(bytes).map(chordOf)
}

describe("chordOf", () => {
  const sent: [name: string, bytes: string, chord: string | null][] = [
    ["a letter", "g", "g"],
    ["a capital letter", "G", "G"],
    ["a capital letter with Shift reported", "\x1b[103;2u", "G"],
    ["a symbol", "$", "$"],
    ["a plus sign", "+", "+"],
    ["a character outside ASCII", "é", "é"],
    ["the space bar", " ", "space"],
    ["Shift and the space bar", "\x1b[32;2u", "space"],
    ["Ctrl+Space", "\x00", "ctrl+space"],
    ["Ctrl+W", "\x17", "ctrl+w"],
    ["Ctrl+W from a kitty terminal", "\x1b[119;5u", "ctrl+w"],
    ["Ctrl+J, sent as a line feed", "\n", "ctrl+j"],
    ["Ctrl+J from a kitty terminal", "\x1b[106;5u", "ctrl+j"],
    ["Ctrl+H", "\b", "ctrl+h"],
    ["Ctrl+Shift+K", "\x1b[107;6u", "ctrl+shift+k"],
    ["Alt+X", "\x1bx", "alt+x"],
    ["Alt+Shift+X", "\x1bX", "alt+shift+x"],
    ["Alt+Shift+X from a kitty terminal", "\x1b[120;4u", "alt+shift+x"],
    ["Enter", "\r", "enter"],
    ["Alt+Enter", "\x1b\r", "alt+enter"],
    ["Ctrl+Enter", "\x1b[13;5u", "ctrl+enter"],
    ["Escape", "\x1b", "escape"],
    ["Tab", "\t", "tab"],
    ["Shift+Tab", "\x1b[Z", "shift+tab"],
    ["an arrow", "\x1b[A", "up"],
    ["Ctrl and an arrow", "\x1b[1;5A", "ctrl+up"],
    ["a held key", "\x1b[106;1:2u", "j"],
    ["a function key", "\x1b[15~", "f5"],
    ["a released key", "\x1b[106;1:3u", null],
    ["a paste", "\x1b[200~dd\x1b[201~", null],
    ["a mouse click", "\x1b[<0;3;4M", null],
  ]
  for (const [name, bytes, chord] of sent) {
    test(`names ${name}`, () => {
      assert.deepEqual(chords(bytes), [chord])
    })
  }
})

describe("parseKeys", () => {
  const written: [text: string, chords: string[]][] = [
    ["j", ["j"]],
    ["gg", ["g", "g"]],
    ["g1", ["g", "1"]],
    ["gT", ["g", "T"]],
    ["+", ["+"]],
    ["g+", ["g", "+"]],
    ["Enter", ["enter"]],
    ["u p", ["u", "p"]],
    ["up", ["up"]],
    ["ctrl+w h", ["ctrl+w", "h"]],
    ["  Ctrl+R  ", ["ctrl+r"]],
    ["ctrl++", ["ctrl++"]],
    ["shift+ctrl+up", ["ctrl+shift+up"]],
    ["shift+tab", ["shift+tab"]],
    ["shift+g", ["G"]],
    ["alt+G", ["alt+shift+g"]],
    ["ctrl+space", ["ctrl+space"]],
  ]
  for (const [text, expected] of written) {
    test(`reads "${text}"`, () => {
      assert.deepEqual(parseKeys(text), expected)
    })
  }

  const refused: [text: string, message: RegExp][] = [
    ["", /empty/],
    ["   ", /empty/],
    ["ctrl+", /not a key/],
    ["cmd+k", /Use ctrl, alt or shift/],
    ["ctrl+foo", /"foo" is neither/],
    ["shift+1", /Write the character/],
    ["shift+space", /Write the character/],
  ]
  for (const [text, message] of refused) {
    test(`refuses "${text}"`, () => {
      assert.throws(() => parseKeys(text), message)
    })
  }
})

describe("formatKeys", () => {
  for (const text of ["gg", "g1", "ctrl+w h", "enter", "+", "u p", "a l t +", "space", "é"]) {
    test(`writes "${text}" so that it reads back the same`, () => {
      const parsed = parseKeys(text)
      assert.equal(formatKeys(parsed), text)
    })
  }
})

describe("displayKeys", () => {
  for (const [keys, shown] of [
    ["gg", "gg"],
    ["G", "G"],
    ["+", "+"],
    ["ctrl+w h", "Ctrl+w h"],
    ["shift+tab", "Shift+Tab"],
    ["ctrl+alt+x", "Ctrl+Alt+x"],
    ["ctrl++", "Ctrl++"],
    ["escape", "Esc"],
    ["pagedown", "PgDn"],
    ["ctrl+space", "Ctrl+Space"],
    ["f5", "F5"],
  ] as const) {
    test(`shows "${keys}" as "${shown}"`, () => {
      assert.equal(displayKeys(parseKeys(keys)), shown)
    })
  }
})

test("isPrintable tells typed characters from other keys", () => {
  assert.deepEqual(["a", "G", "é", "😀", "space"].map(isPrintable), [true, true, true, true, true])
  assert.deepEqual(["enter", "ctrl+w", "up"].map(isPrintable), [false, false, false])
})

test("typedText is what a text field receives from a key", () => {
  for (const [name, bytes, text] of [
    ["a letter", "g", "g"],
    ["a capital letter with Shift reported", "\x1b[103;2u", "G"],
    ["the space bar", " ", " "],
    ["a character outside ASCII", "é", "é"],
    ["a paste", "\x1b[200~a b\nc\x1b[201~", "a b\nc"],
    ["Ctrl+W", "\x17", ""],
    ["Enter", "\r", ""],
    ["the release of a letter", "\x1b[103;1:3u", ""],
  ] as const) {
    const keys = createKeyReader({ escapeDelay: 0 }).read(bytes)
    assert.deepEqual(keys.map(typedText), [text], name)
  }
})
