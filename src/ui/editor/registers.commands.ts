// The command that lists the registers.
import { truncate, widthOf } from "tui"
import { visible } from "../../core/index.ts"
import { notify } from "../actions.ts"
import type { Command } from "../command-line/registry.ts"
import { inform } from "../components/dialog.ts"
import { type Area, put } from "../draw.ts"
import type { App } from "../panel.ts"
import { registerNames } from "./registers.ts"
import type { Vim } from "./vim.ts"

/** The most of a text that is read for its row, which is enough for the widest box. */
const shownLength = 200

/** The columns of the name, and of what was taken: `lines` or `text`. */
const nameColumns = 4
const kindColumns = 7

/** A row of the list. */
interface RegisterRow {
  readonly name: string
  readonly kind: string
  readonly text: string
}

function rowsOf(vim: Vim): RegisterRow[] {
  const rows: RegisterRow[] = []
  for (const name of registerNames) {
    const taken = vim.registerText(name)
    if (taken !== undefined) {
      const { text, mode } = taken
      const cut = text.length > shownLength ? "…" : ""
      rows.push({
        name: `"${name}`,
        kind: mode === "line" ? "lines" : "text",
        text: visible(text.slice(0, shownLength)) + cut,
      })
    }
  }
  return rows
}

function drawRegisters(area: Area, rows: readonly RegisterRow[]): void {
  const { theme, rect } = area
  const start = nameColumns + kindColumns
  for (const [index, { name, kind, text }] of rows.slice(0, rect.rows).entries()) {
    put(area, 0, index, name, { fg: theme.focus })
    put(area, nameColumns, index, kind, { fg: theme.muted })
    put(area, start, index, truncate(text, Math.max(0, rect.columns - start)))
  }
}

/** Lists the registers that hold something. */
function showRegisters(app: App): void {
  const { vim } = app.state.editor
  const rows = rowsOf(vim)
  if (vim.message !== undefined) {
    // Why the clipboard is not in the list.
    notify(app.state, vim.message)
  }
  if (rows.length === 0) {
    notify(app.state, "Every register is empty.")
    return
  }
  const columns = Math.max(...rows.map(({ text }) => widthOf(text))) + nameColumns + kindColumns
  app.run(() =>
    inform(app, {
      title: "Registers",
      message: 'Type " and a name before y, d or p. Kept until you quit.',
      body: {
        columns,
        rows: rows.length,
        draw: (area, first) => drawRegisters(area, rows.slice(first)),
      },
    }),
  )
}

/** The command that lists the registers. */
export function registersCommands(app: App): readonly Command[] {
  return [
    {
      name: "registers",
      aliases: ["reg"],
      description: "show what was yanked and deleted",
      run: () => showRegisters(app),
    },
  ]
}
