// Turns the recording into the screens that the page draws: node record/screens.ts
// The clips of the README use `convert` too.
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import type { IBufferCell } from "@xterm/headless"
import xterm from "@xterm/headless"
import type { CastEvent } from "./terminal.ts"

/** A colour of the program: `#rrggbb`, a number of the palette, or null for the default one. */
type Paint = string | number | null
/** Foreground, background, then `b`old, `i`talic, `d`im, `u`nderlined, in`v`erse. */
type Style = [foreground: Paint, background: Paint, flags: string]
type Cell = [column: number, text: string, width: number, style: number]

function paint(isDefault: boolean, isRgb: boolean, value: number): Paint {
  return isDefault ? null : isRgb ? `#${value.toString(16).padStart(6, "0")}` : value
}

function styleOf(cell: IBufferCell): Style {
  const flags = [
    cell.isBold() ? "b" : "",
    cell.isItalic() ? "i" : "",
    cell.isDim() ? "d" : "",
    cell.isUnderline() ? "u" : "",
    cell.isInverse() ? "v" : "",
  ].join("")
  return [
    paint(cell.isFgDefault(), cell.isFgRGB(), cell.getFgColor()),
    paint(cell.isBgDefault(), cell.isBgRGB(), cell.getBgColor()),
    flags,
  ]
}

/** Reads `<name>.cast` in a directory, and writes `<name>.json` beside it. */
export async function convert(name: string, out: string): Promise<void> {
  const [header, ...lines] = readFileSync(`${out}${name}.cast`, "utf8").trim().split("\n")
  const { width, height } = JSON.parse(header ?? "{}") as { width: number; height: number }
  const terminal = new xterm.Terminal({ cols: width, rows: height, allowProposedApi: true })
  let cursorShown = true
  let cursorShape = 0
  terminal.parser.registerCsiHandler({ prefix: "?", final: "h" }, (codes) => {
    cursorShown ||= codes.includes(25)
    return false
  })
  terminal.parser.registerCsiHandler({ prefix: "?", final: "l" }, (codes) => {
    cursorShown &&= !codes.includes(25)
    return false
  })
  terminal.parser.registerCsiHandler({ intermediates: " ", final: "q" }, (codes) => {
    cursorShape = Number(codes[0] ?? 0)
    return false
  })

  const styles: Style[] = []
  const styleIds = new Map<string, number>()
  const rows: Cell[][] = []
  const rowIds = new Map<string, number>()
  const idOf = <Value>(ids: Map<string, number>, list: Value[], value: Value): number => {
    const key = JSON.stringify(value)
    const known = ids.get(key)
    if (known !== undefined) {
      return known
    }
    ids.set(key, list.length)
    return list.push(value) - 1
  }
  const readRow = (row: number): Cell[] => {
    const { active } = terminal.buffer
    const line = active.getLine(active.baseY + row)
    const cells: Cell[] = []
    for (let column = 0; column < width; column += 1) {
      const cell = line?.getCell(column)
      if (cell === undefined || cell.getWidth() === 0) {
        continue
      }
      const text = cell.getChars()
      const style = styleOf(cell)
      if (text.trim() !== "" || style[1] !== null || style[2].includes("v")) {
        cells.push([column, text, cell.getWidth(), idOf(styleIds, styles, style)])
      }
    }
    return cells
  }

  const screens: { at: number; rows: number[]; cursor: number[] | null }[] = []
  const marks: Record<string, number> = {}
  const keys: [number, string][] = []
  const strokes: [number, number][] = []
  for (const [at, kind, data] of lines.map((line) => JSON.parse(line) as CastEvent)) {
    if (kind === "m") {
      marks[data] = at
    } else if (kind === "i") {
      keys.push([at, data])
    } else if (kind === "k") {
      strokes.push([at, data.length])
    } else {
      await new Promise<void>((resolve) => terminal.write(data, resolve))
      const { active } = terminal.buffer
      screens.push({
        at,
        rows: Array.from({ length: height }, (_, row) => idOf(rowIds, rows, readRow(row))),
        cursor: cursorShown ? [active.cursorX, active.cursorY, cursorShape] : null,
      })
    }
  }
  const content = { columns: width, height, styles, rows, screens, marks, keys, strokes }
  writeFileSync(`${out}${name}.json`, JSON.stringify(content))
  const characters = new Set(rows.flat().map(([, text]) => text))
  const unusual = [...characters].filter((text) => /[^\x20-\x7e]/.test(text)).join("")
  console.log(`${name}.json: ${screens.length} screens, ${rows.length} rows. ${unusual}`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = fileURLToPath(new URL("../out/", import.meta.url))
  if (!existsSync(`${out}app.cast`)) {
    throw new Error("There is no out/app.cast. Run node record/record.ts first.")
  }
  await convert("app", out)
}
