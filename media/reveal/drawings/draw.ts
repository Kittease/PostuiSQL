// Plots the borders of the six panels from what the program drew: node drawings/draw.ts
// Each sheet is an SVG of 560x440 that follows the drafting standard of the Plotter skill.
// A sheet is one closed line, without the title of the panel nor what is in it.
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { cell, middle } from "../cells.js"

interface Screens {
  columns: number
  height: number
  rows: [column: number, text: string, width: number, style: number][][]
  screens: { at: number; rows: number[] }[]
  marks: Record<string, number>
}

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8")
const app = JSON.parse(read("../out/app.json")) as Screens

/** What the program showed at a mark, one string per row, one character per cell. */
function screenAt(mark: string, after = 0): string[][] {
  const at = (app.marks[mark] ?? Number.NaN) + after
  const shown = app.screens.findLast((screen) => screen.at <= at)
  if (shown === undefined) {
    throw new Error(`The recording shows nothing at "${mark}". Record it again.`)
  }
  return shown.rows.map((id) => {
    const line = Array.from({ length: app.columns }, () => " ")
    for (const [column, text] of app.rows[id] ?? []) {
      line[column] = text === "" ? " " : text
    }
    return line
  })
}

interface Panel {
  column: number
  row: number
  columns: number
  rows: number
  screen: string[][]
}

/** Finds the frame that has this number in its border, `╭─ 3 Changes ─╮`. */
function panelOf(number: number, mark: string, after = 0): Panel {
  const screen = screenAt(mark, after)
  for (const [row, line] of screen.entries()) {
    for (let column = 0; column < line.length; column += 1) {
      if (line[column] === "╭" && line[column + 3] === String(number)) {
        const right = line.indexOf("╮", column)
        const bottom = screen.findIndex((below, y) => y > row && below[column] === "╰")
        return { column, row, columns: right - column + 1, rows: bottom - row + 1, screen }
      }
    }
  }
  throw new Error(`The recording has no panel ${number} at "${mark}".`)
}

const round = (value: number) => Number(value.toFixed(3))

/**
 * Plots the border of a panel. Its marks are in the order of the pen, which never leaves the paper:
 * from the end of the title, around the panel, then along the title. The part `frame` is where the
 * program draws the border too, and the part `gap` is where it writes on the border.
 */
function plot(file: string, title: string, number: number): void {
  const { column, row, columns, rows, screen } = panelOf(number, "start")
  const [width, height] = [(columns - 1) * cell.width, (rows - 1) * cell.height]
  const scale = Math.min(480 / width, 360 / height)
  const [left, top] = [280 - (width * scale) / 2, 220 - (height * scale) / 2]
  /** The place of a column, from the left border. Whole numbers are where the border lines are. */
  const x = (at: number) => round(left + at * cell.width * scale)
  const [x0, x1, y0, y1] = [x(0), x(columns - 1), round(top), round(top + height * scale)]
  const r = round(middle.radius * scale)

  const border = (at: number) => (screen[at] ?? []).slice(column, column + columns)
  const upper = border(row)
  const isLine = (at: number) => upper[at] === "─" || upper[at] === "╮"
  let resume = 3
  while (!isLine(resume) || !isLine(resume + 1)) {
    resume += 1
  }
  // A line goes to the edge of its cell, and the border lines are not quite in the middle.
  const [before, after] = [middle.x / cell.width, (cell.width - middle.x) / cell.width]
  const marks: string[] = []
  const mark = (part: "frame" | "gap", d: string) => {
    marks.push(`<path data-part="${part}" data-plotter-role="primary" opacity="1" d="${d}"/>`)
  }
  const start = x(resume - before)
  const end = x(1 + after)
  let from = `M${start} ${y0}H${round(x1 - r)}a${r} ${r} 0 0 1 ${r} ${r}V${round(y1 - r)}a${r} ${r} 0 0 1 ${-r} ${r}`
  // The program writes on the lower border of some panels, such as `─ table ─╯`.
  const lower = border(row + rows - 1).slice(1, columns - 1)
  const noteFrom = lower.findIndex((text) => text !== "─") + 1
  if (noteFrom > 0) {
    const noteTo = lower.findLastIndex((text) => text !== "─") + 1
    const [right, last] = [x(noteTo + 1 - before), x(noteFrom - 1 + after)]
    mark("frame", `${from}H${right}`)
    mark("gap", `M${right} ${y1}H${last}`)
    from = `M${last} ${y1}`
  }
  mark(
    "frame",
    `${from}H${round(x0 + r)}a${r} ${r} 0 0 1 ${-r} ${-r}V${round(y0 + r)}a${r} ${r} 0 0 1 ${r} ${-r}H${end}`,
  )
  mark("gap", `M${end} ${y0}H${start}`)

  const place = [column, row, columns, rows].join(" ")
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 440" width="560" height="440" data-cells="${place}" data-left="${x0}" data-top="${y0}" data-scale="${scale}" role="img" color="#383a42">`,
    `<title>${title}</title>`,
    `<desc>The border of the panel, at the scale of its cells.</desc>`,
    `<g fill="none" stroke="currentColor" stroke-width="1">`,
    ...marks,
    "</g>",
    "</svg>",
  ]
  const path = fileURLToPath(new URL(`${file}.svg`, import.meta.url))
  writeFileSync(path, `${svg.join("\n").replaceAll("&", "&amp;")}\n`)
  console.log(`drawings/${file}.svg: ${marks.length} marks`)
}

plot("1-profiles", "Profiles", 1)
plot("2-schema", "Schema", 2)
plot("3-changes", "Changes", 3)
plot("4-queries", "Queries & reports", 4)
plot("5-sql", "SQL", 5)
plot("6-results", "Results", 6)
