// The command that lists the marks.
import { notify } from "../actions.ts"
import { contentOf, shortNameOf } from "../buffers/buffers.ts"
import type { Command } from "../command-line/registry.ts"
import type { App } from "../panel.ts"
import type { AppState } from "../state.ts"
import { isCapitalMark } from "./marks.ts"
import { type NamedText, showNamedTexts } from "./named-texts.ts"

/** The marks of the buffer on the screen, and the capital ones of the others, by name. */
function rowsOf(state: AppState): NamedText[] {
  const rows: NamedText[] = []
  for (const buffer of state.buffers.list) {
    const { open, editor } = contentOf(state, buffer)
    const isActive = buffer.id === state.buffers.active
    const { marks, lines } = editor.vim.buffer
    for (const { name, line, column } of marks) {
      if (isActive || isCapitalMark(name)) {
        const text = line < lines.length ? (lines[line] ?? "") : ""
        rows.push({
          name,
          kind: `${line + 1}:${column + 1}`,
          // As in vim, a mark of another buffer says which one.
          text: isActive ? text : `${shortNameOf(open)}: ${text}`,
        })
      }
    }
  }
  // As in vim: the last jump, then the small letters, then the capitals.
  const rank = (name: string) => (isCapitalMark(name) ? `~${name}` : name)
  return rows.sort((one, other) => (rank(one.name) < rank(other.name) ? -1 : 1))
}

function showMarks(app: App): void {
  const rows = rowsOf(app.state)
  if (rows.length === 0) {
    notify(app.state, "No mark is set. In the SQL editor, m and a letter set one.")
    return
  }
  showNamedTexts(
    app,
    "Marks",
    "Type ' and a name to go to its line, or ` to its exact place. Kept until you close the buffer.",
    rows,
  )
}

/** The command that lists the marks. */
export function marksCommands(app: App): readonly Command[] {
  return [
    {
      name: "marks",
      description: "show the marks of the editor",
      run: () => showMarks(app),
    },
  ]
}
