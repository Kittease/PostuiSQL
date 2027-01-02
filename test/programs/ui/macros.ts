// The macros: every case that was compared with vim, then one that is recorded, one that is stopped and
// one that stops by itself, in the app.
import { createKeyReader, type Key } from "tui"
import { focusPanel, openObject } from "../../../src/ui/actions.ts"
import { TextBuffer } from "../../../src/ui/editor/buffer.ts"
import { clustersOf } from "../../../src/ui/editor/graphemes.ts"
import { plainTextOf } from "../../../src/ui/editor/registers.ts"
import { Vim } from "../../../src/ui/editor/vim.ts"
import { macroCases } from "../../fixtures/vim-macros.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  " cases, 0 others",
  'recorded "one,\\ntwo\\nthree" true',
  'played "one,\\ntwo,\\nthree," false',
  'stopped "ab" true false',
  "The macro stopped after 100,000 times.",
  "record a macro in a register, or end it",
]

/** A text whose cursor is at `|`. */
function marked(text: string): { text: string; line: number; column: number } {
  const before = text.slice(0, text.indexOf("|")).split("\n")
  return {
    text: text.replace("|", ""),
    line: before.length - 1,
    column: clustersOf(before.at(-1) ?? "").length,
  }
}

/** The keys of a terminal that sends these bytes. Escape is a key of its own, unless `[` follows. */
function keysOf(bytes: string): Key[] {
  const reader = createKeyReader({ escapeDelay: 0 })
  const keys: Key[] = []
  let at = 0
  while (at < bytes.length) {
    const isSequence = bytes.startsWith("\x1b[", at)
    const length = isSequence ? (bytes.startsWith("\x1b[3~", at) ? 4 : 3) : 1
    keys.push(...reader.read(bytes.slice(at, at + length)))
    at += length
  }
  return keys
}

export async function run(): Promise<void> {
  let others = 0
  for (const [keys, given, before, after, registers] of macroCases) {
    const start = marked(before)
    const buffer = new TextBuffer(start.text)
    buffer.moveTo({ line: start.line, column: start.column })
    const vim = new Vim(buffer)
    for (const register of given) {
      vim.register.record(register.charAt(0), register.slice(1))
    }
    for (const key of keysOf(keys.replaceAll(" ", ""))) {
      vim.handle(key)
    }
    while (vim.playing !== undefined) {
      vim.playTurn()
    }
    const held = registers.map((one) => {
      const taken = vim.register.get(one.charAt(0))
      return one.charAt(0) + (taken === undefined ? "" : plainTextOf(taken))
    })
    const end = marked(after)
    const { line, column } = buffer.cursor
    const found = [buffer.text, line, column, held]
    if (JSON.stringify(found) !== JSON.stringify([end.text, end.line, end.column, registers])) {
      others++
      console.log(JSON.stringify(keys), JSON.stringify(before), JSON.stringify(found))
    }
  }
  console.log(`${macroCases.length} cases, ${others} others`)

  const ui = openUiTest()
  await ui.settle()
  const open = (text: string) => {
    ui.update((state) => {
      state.notifications = []
      openObject(state, { kind: "query", title: text }, text)
      focusPanel(state, "sql")
    })
  }
  const text = () => JSON.stringify(ui.app.state.editor.vim.buffer.text)
  open("one\ntwo\nthree")
  ui.press("q", "a", "A", ",", "escape", "j")
  console.log("recorded", text(), ui.screen().includes("recording @a"))
  console.log(ui.screen())
  ui.press("q", "2", "@", "a")
  console.log("played", text(), ui.screen().includes("recording @a"))

  open("ab")
  ui.app.state.editor.vim.register.record("b", "ix\x1bu@b")
  ui.press("@", "b", "x")
  const isPlaying = ui.screen().includes('Playing the macro "b')
  ui.press("ctrl+c")
  await ui.settle()
  // It can stop after any of its keys: one undo takes back what it did.
  ui.press("u")
  console.log("stopped", text(), isPlaying, ui.app.state.editor.vim.playing !== undefined)

  ui.app.state.editor.vim.register.record("c", "G0@c")
  ui.press("@", "c")
  await ui.settle()
  console.log(ui.screen())
  ui.press("?", "/")
  ui.terminal.type("record a macro")
  console.log(ui.screen())
}
