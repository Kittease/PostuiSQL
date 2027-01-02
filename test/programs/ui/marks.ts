// The marks: every case of one buffer that was compared with vim, then a capital one that opens its
// buffer, in a macro too, and the list, in the app.
import { createKeyReader, type Key } from "tui"
import { focusPanel, openObject } from "../../../src/ui/actions.ts"
import { TextBuffer } from "../../../src/ui/editor/buffer.ts"
import { clustersOf } from "../../../src/ui/editor/graphemes.ts"
import { Vim } from "../../../src/ui/editor/vim.ts"
import { markCases } from "../../fixtures/vim-marks.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  " cases, 0 others",
  'arrived "one\\ntwo\\nthree" 1 1',
  'played "one\\n\\nthree" 1 0',
  'left "ur\\nfive"',
  "first: ",
  'The mark "x" is not set in this buffer.',
  "go to the exact place of a mark",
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

/** The keys of a terminal that sends these characters one by one. */
function keysOf(characters: string): Key[] {
  const reader = createKeyReader({ escapeDelay: 0 })
  const keys: Key[] = []
  for (const character of characters) {
    keys.push(...reader.read(character))
  }
  return keys
}

function marksOf(buffer: TextBuffer): string {
  const written: string[] = []
  for (const name of ["a", "b", "A", "'"]) {
    const mark = buffer.mark(name)
    if (mark !== undefined) {
      written.push(`${name}${mark.line + 1}:${mark.column + 1}`)
    }
  }
  return written.join(" ")
}

export async function run(): Promise<void> {
  let others = 0
  for (const [keys, before, after, marks] of markCases) {
    const start = marked(before)
    const buffer = new TextBuffer(start.text)
    buffer.moveTo({ line: start.line, column: start.column })
    const vim = new Vim(buffer)
    for (const key of keysOf(keys.replaceAll(" ", ""))) {
      vim.handle(key)
    }
    const end = marked(after)
    const { line, column } = buffer.cursor
    const found = [buffer.text, line, column, marksOf(buffer)]
    if (JSON.stringify(found) !== JSON.stringify([end.text, end.line, end.column, marks])) {
      others++
      console.log(JSON.stringify(keys), JSON.stringify(before), JSON.stringify(found))
    }
  }
  console.log(`${markCases.length} cases, ${others} others`)

  const ui = openUiTest()
  await ui.settle()
  const open = (title: string, text: string) => {
    ui.update((state) => {
      openObject(state, { kind: "query", title }, text)
      focusPanel(state, "sql")
    })
  }
  const text = () => JSON.stringify(ui.app.state.editor.vim.buffer.text)
  const cursor = () => ui.app.state.editor.vim.buffer.cursor
  open("first", "one\ntwo\nthree")
  ui.press("j", "l", "m", "A", "g", "g")
  open("second", "four\nfive")
  ui.press("`", "A")
  console.log("arrived", text(), cursor().line, cursor().column)
  ui.press("ctrl+o", "q", "a", "x", "`", "A", "x", "q", "@", "a")
  await ui.settle()
  ui.press("ctrl+o")
  await ui.settle()
  ui.press("@", "a")
  await ui.settle()
  console.log("played", text(), cursor().line, cursor().column)
  ui.press("ctrl+o")
  console.log("left", text())
  ui.press("m", "b", ":")
  ui.terminal.type("marks")
  ui.press("enter")
  console.log(ui.screen())
  ui.press("escape", "d", "'", "x")
  console.log(ui.screen())
  ui.press("?", "/")
  ui.terminal.type("place of a mark")
  console.log(ui.screen())
}
