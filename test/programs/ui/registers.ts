// The registers: every case that was compared with vim, then the clipboard, the list and the help, in
// the app.
import { createKeyReader, type Key } from "tui"
import { openObject } from "../../../src/ui/actions.ts"
import { TextBuffer } from "../../../src/ui/editor/buffer.ts"
import { clustersOf } from "../../../src/ui/editor/graphemes.ts"
import { plainTextOf, type Registers } from "../../../src/ui/editor/registers.ts"
import { Vim } from "../../../src/ui/editor/vim.ts"
import { registerCases } from "../../fixtures/vim-registers.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  " cases, 0 others",
  'clipboard "éx\\nb\\n漢é"',
  "─ Registers ─",
  '"a  text   é',
  '"1  lines  b',
  '"+  text   x\\nb',
  "The clipboard was not read. Do this.",
  "put a register in the text",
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

/** The registers that hold something, as the cases have them. */
function held(registers: Registers): string[] {
  const found: string[] = []
  for (const name of '"0123456789-ab') {
    const taken = registers.get(name)
    if (taken !== undefined) {
      found.push(name + plainTextOf(taken))
    }
  }
  return found
}

export async function run(): Promise<void> {
  let others = 0
  for (const [keys, before, after, registers] of registerCases) {
    const start = marked(before)
    const buffer = new TextBuffer(start.text)
    buffer.moveTo({ line: start.line, column: start.column })
    const vim = new Vim(buffer)
    const reader = createKeyReader({ escapeDelay: 0 })
    const typed: Key[] = []
    // One at a time, so that Escape is a key of its own.
    for (const character of keys.replaceAll(" ", "")) {
      typed.push(...reader.read(character))
    }
    for (const key of typed) {
      vim.handle(key)
    }
    const end = marked(after)
    const { line, column } = buffer.cursor
    const found = [buffer.text, line, column, held(vim.register)]
    if (JSON.stringify(found) !== JSON.stringify([end.text, end.line, end.column, registers])) {
      others++
      console.log(JSON.stringify(keys), JSON.stringify(before), JSON.stringify(found))
    }
  }
  console.log(`${registerCases.length} cases, ${others} others`)

  const ui = openUiTest()
  await ui.settle()
  ui.press("g", "5")
  const show = (name: string) => {
    const { buffer, mode } = ui.app.state.editor.vim
    console.log(name, JSON.stringify(buffer.text))
    console.log(ui.screen(), mode, JSON.stringify(ui.terminal.frame.cursor))
  }
  const command = (line: string) => {
    ui.press(":")
    ui.terminal.type(line)
    ui.press("enter")
  }
  command("registers")
  show("nothing")
  ui.update((state) => {
    state.notifications = []
    openObject(state, { kind: "query", title: "scratch" }, "é\nb\n漢")
  })
  ui.press('"', "a", "y", "l", "j", "d", "d", "k")
  ui.services.clipboard.text = "x\r\nb"
  ui.press('"', "+", "p", "G", "A", "ctrl+r", "a")
  await ui.settle()
  ui.press("escape")
  show("clipboard")
  command("registers")
  show("list")
  ui.press("escape")
  ui.services.clipboard.unreadable = "Do this."
  ui.press('"', "*", "P")
  show("unreadable")
  ui.press("3", '"', "Q", "2")
  show("keys")
  ui.press("escape", "?", "/")
  ui.terminal.type("put a register")
  show("help")
}
