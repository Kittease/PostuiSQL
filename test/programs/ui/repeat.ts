// `.`, `~` and `J`: every case that was compared with vim, and what was typed with pairs and with a
// suggestion, in the app.
import { createKeyReader, type Key } from "tui"
import { openObject } from "../../../src/ui/actions.ts"
import { TextBuffer } from "../../../src/ui/editor/buffer.ts"
import { clustersOf } from "../../../src/ui/editor/graphemes.ts"
import { Vim } from "../../../src/ui/editor/vim.ts"
import { repeatCases } from "../../fixtures/vim-repeat.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  " cases, 0 others",
  'typed "a f(b) SELECT \\nc f(b) SELECT \\n漢"',
  'three lines "a f(b) SELECT \\nc f(b) SELECT \\n漢\\nÉ;\\nÉ;\\nÉ;"',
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

/** Delete and the left arrow. */
const sequences: readonly string[] = ["\x1b[3~", "\x1b[D"]

/** The keys of some bytes. Escape is read alone, unless it starts the sequence of a key. */
function keysOf(bytes: string): Key[] {
  const reader = createKeyReader({ escapeDelay: 0 })
  const keys: Key[] = []
  let index = 0
  while (index < bytes.length) {
    const sequence = sequences.find((one) => bytes.startsWith(one, index))
    const next = sequence ?? bytes.charAt(index)
    keys.push(...reader.read(next))
    index += next.length
  }
  return keys
}

export async function run(): Promise<void> {
  let others = 0
  for (const [keys, before, after, register] of repeatCases) {
    const start = marked(before)
    const buffer = new TextBuffer(start.text)
    buffer.moveTo({ line: start.line, column: start.column })
    const vim = new Vim(buffer)
    for (const key of keysOf(keys.replaceAll(" ", ""))) {
      vim.handle(key)
    }
    const end = marked(after)
    const { line, column } = buffer.cursor
    const found = [buffer.text, line, column, vim.register.plainText]
    if (JSON.stringify(found) !== JSON.stringify([end.text, end.line, end.column, register])) {
      others++
      console.log(JSON.stringify(keys), JSON.stringify(before), JSON.stringify(found))
    }
  }
  console.log(`${repeatCases.length} cases, ${others} others`)

  const ui = openUiTest()
  await ui.settle()
  ui.press("g", "5")
  const show = (name: string) => {
    const { buffer, mode } = ui.app.state.editor.vim
    console.log(name, JSON.stringify(buffer.text))
    console.log(ui.screen(), mode, JSON.stringify(ui.terminal.frame.cursor))
  }
  ui.press(".")
  show("nothing to repeat")
  ui.update((state) => {
    openObject(state, { kind: "query", title: "scratch" }, "a\nc\n漢")
  })
  ui.press("A")
  ui.terminal.type(" f(b) sel")
  await ui.settle()
  ui.press("tab", " ", "escape", "j", ".")
  show("typed")
  ui.press("G", "o")
  ui.terminal.type("é;")
  ui.press("escape", "0", "~", "u", "u", "o")
  ui.terminal.type("É;")
  ui.press("escape", "u", "3", ".")
  show("three lines")
  ui.press("V", "k", "~", "g", "g", ".", "J", ".", "2")
  show("lines")
  ui.press("?", "/")
  ui.terminal.type("repeat the last")
  show("help")
}
