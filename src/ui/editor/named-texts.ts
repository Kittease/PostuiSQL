// The box that lists the registers or the marks: a name, what it is, and the text there.
import { truncate, widthOf } from "tui"
import { visible } from "../../core/index.ts"
import { inform } from "../components/dialog.ts"
import { type Area, put } from "../draw.ts"
import type { App } from "../panel.ts"

/** The most of a text that is read for its row, which is enough for the widest box. */
const shownLength = 200

/** The columns of the name. */
const nameColumns = 4

/** A row of the list. */
export interface NamedText {
  readonly name: string
  /** What the text is, or where it is. */
  readonly kind: string
  readonly text: string
}

function shown(text: string): string {
  return visible(text.slice(0, shownLength)) + (text.length > shownLength ? "…" : "")
}

function drawRows(area: Area, rows: readonly NamedText[], start: number): void {
  const { theme, rect } = area
  for (const [index, { name, kind, text }] of rows.slice(0, rect.rows).entries()) {
    put(area, 0, index, name, { fg: theme.focus })
    put(area, nameColumns, index, kind, { fg: theme.muted })
    put(area, start, index, truncate(shown(text), Math.max(0, rect.columns - start)))
  }
}

/** Shows rows in a box that scrolls, until a key closes it. There must be one at least. */
export function showNamedTexts(
  app: App,
  title: string,
  message: string,
  rows: readonly NamedText[],
): void {
  const start = nameColumns + Math.max(...rows.map(({ kind }) => widthOf(kind))) + 2
  const columns = start + Math.max(...rows.map(({ text }) => widthOf(shown(text))))
  app.run(() =>
    inform(app, {
      title,
      message,
      body: {
        columns,
        rows: rows.length,
        draw: (area, first) => drawRows(area, rows.slice(first), start),
      },
    }),
  )
}
