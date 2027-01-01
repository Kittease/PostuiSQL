// The text objects: every case that was compared with vim, statements, and a selection in the app.
import { createKeyReader } from "tui"
import { openObject } from "../../../src/ui/actions.ts"
import { TextBuffer } from "../../../src/ui/editor/buffer.ts"
import { Vim } from "../../../src/ui/editor/vim.ts"
import { doubledCases, objectCases } from "../../fixtures/vim-objects.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  " cases, 0 others",
  'das ["SELECT 1;\\nSELECT 3;"',
  'dis ["SELECT 1;\\n;\\nSELECT 3;"',
  `v i s ["SELECT 1;\\nSELECT 'a;b',\\n  漢;\\nSELECT 3;"`,
]

/** A text whose cursor is at `|`. */
function marked(text: string): { text: string; line: number; column: number } {
  const before = text.slice(0, text.indexOf("|")).split("\n")
  return {
    text: text.replace("|", ""),
    line: before.length - 1,
    column: before.at(-1)?.length ?? 0,
  }
}

export async function run(): Promise<void> {
  const cases = [...objectCases, ...doubledCases]
  let others = 0
  for (const [keys, before, after, register] of cases) {
    const start = marked(before)
    const buffer = new TextBuffer(start.text)
    buffer.moveTo({ line: start.line, column: start.column })
    const vim = new Vim(buffer)
    const reader = createKeyReader({ escapeDelay: 0 })
    for (const character of keys.replaceAll(" ", "")) {
      for (const key of reader.read(character)) {
        vim.handle(key)
      }
    }
    const end = marked(after)
    const { line, column } = buffer.cursor
    const found = [buffer.text, line, column, vim.register.plainText]
    if (JSON.stringify(found) !== JSON.stringify([end.text, end.line, end.column, register])) {
      others++
      console.log(keys, JSON.stringify(before), JSON.stringify(found))
    }
  }
  console.log(`${cases.length} cases, ${others} others`)

  const ui = openUiTest()
  await ui.settle()
  ui.press("g", "5")
  ui.update((state) => {
    openObject(
      state,
      { kind: "query", title: "scratch" },
      "SELECT 1;\nSELECT 'a;b',\n  漢;\nSELECT 3;",
    )
  })
  ui.press("j", "w")
  for (const keys of ["d a s", "u", "d i s", "u", "v i s", "escape", "v i '", "a p", "q"]) {
    ui.press(...keys.split(" "))
    const { buffer, mode } = ui.app.state.editor.vim
    console.log(keys.replace(/^d (.) s$/, "d$1s"), JSON.stringify([buffer.text, mode]))
    console.log(ui.screen(), JSON.stringify([buffer.selection ?? null, ui.terminal.frame.cursor]))
  }
}
