// Plots the six panels from what the program drew: node drawings/draw.ts
// Each sheet is an SVG of 560x440 that follows the drafting standard of the Plotter skill.
// A sheet holds what is in the panel and no label: the video shows them without a word.
// The order of the marks in a file is the order in which the pen draws them.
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

/** The opacity of each role, from `assets/foundation/standard.json` of the skill. */
const roles = { primary: 1, secondary: 0.32 } as const
type Role = keyof typeof roles

/** What a mark becomes when the program takes its place. */
type Part = "frame" | "text"

/** A sheet in progress. Lengths are units of the sheet, and `x` and `y` take cells of the panel. */
class Sheet {
  private readonly panel: Panel
  private readonly scale: number
  private readonly left: number
  private readonly top: number
  private readonly marks: string[] = []

  constructor(panel: Panel) {
    this.panel = panel
    const width = (panel.columns - 1) * cell.width
    const height = (panel.rows - 1) * cell.height
    this.scale = Math.min(480 / width, 360 / height)
    this.left = 280 - (width * this.scale) / 2
    this.top = 220 - (height * this.scale) / 2
  }

  /** The place of a column, from the left border. Whole numbers are where the border lines are. */
  x(column: number): number {
    return round(this.left + column * cell.width * this.scale)
  }
  y(row: number): number {
    return round(this.top + row * cell.height * this.scale)
  }
  /** A length in pixels of the picture. */
  size(pixels: number): number {
    return round(pixels * this.scale)
  }
  get right(): number {
    return this.x(this.panel.columns - 1)
  }
  get bottom(): number {
    return this.y(this.panel.rows - 1)
  }

  path(role: Role, part: Part, d: string, more = ""): void {
    this.marks.push(
      `<path data-part="${part}" data-plotter-role="${role}" opacity="${roles[role]}"${more} d="${d}"/>`,
    )
  }
  line(role: Role, part: Part, x1: number, y1: number, x2: number, y2: number): void {
    this.path(role, part, `M${round(x1)} ${round(y1)}L${round(x2)} ${round(y2)}`)
  }
  circle(role: Role, part: Part, x: number, y: number, radius: number, filled = false): void {
    const r = round(radius)
    this.path(
      role,
      part,
      `M${round(x - r)} ${y}a${r} ${r} 0 1 1 ${2 * r} 0a${r} ${r} 0 1 1 ${-2 * r} 0Z`,
      filled ? ' fill="currentColor"' : "",
    )
  }
  /** The border, from the end of the title around to its start, as the program leaves it open. */
  frame(): void {
    const border = this.panel.screen[this.panel.row] ?? []
    const cells = border.slice(this.panel.column, this.panel.column + this.panel.columns)
    const r = this.size(middle.radius)
    const isLine = (column: number) => cells[column] === "─" || cells[column] === "╮"
    let resume = 3
    while (!isLine(resume) || !isLine(resume + 1)) {
      resume += 1
    }
    const [x0, x1, y0, y1] = [this.x(0), this.right, this.y(0), this.bottom]
    // A line goes to the edge of its cell, and the border lines are not quite in the middle.
    const [before, after] = [middle.x / cell.width, (cell.width - middle.x) / cell.width]
    // The program writes on the lower border of some panels, such as `─ table ─╯`.
    const below = this.panel.screen[this.panel.row + this.panel.rows - 1] ?? []
    const lower = below.slice(this.panel.column + 1, this.panel.column + this.panel.columns - 1)
    const noteFrom = lower.findIndex((text) => text !== "─") + 1 || -1
    const noteTo = lower.findLastIndex((text) => text !== "─") + 1
    const corners = [
      `M${this.x(resume - before)} ${y0}H${round(x1 - r)}a${r} ${r} 0 0 1 ${r} ${r}`,
      `V${round(y1 - r)}a${r} ${r} 0 0 1 ${-r} ${r}`,
      ...(noteFrom < 0
        ? []
        : [`H${this.x(noteTo + 1 - before)}M${this.x(noteFrom - 1 + after)} ${y1}`]),
      `H${round(x0 + r)}a${r} ${r} 0 0 1 ${-r} ${-r}`,
      `V${round(y0 + r)}a${r} ${r} 0 0 1 ${r} ${-r}H${this.x(1 + after)}`,
    ]
    this.path("primary", "frame", corners.join(""))
    this.words(0, 2, resume - 1)
    if (noteFrom >= 0) {
      this.words(this.panel.rows - 1, noteFrom, noteTo)
    }
  }

  /** One stroke for each word of a row, where the program writes it. */
  words(row: number, from = 1, to = this.panel.columns - 2, gap = 1): void {
    const line = this.panel.screen[this.panel.row + row] ?? []
    let start = -1
    let blank = 0
    for (let column = from; column <= to + gap; column += 1) {
      const text = column <= to ? (line[this.panel.column + column] ?? " ") : " "
      const inked = text !== " " && !/[─│◻●○▾◇▦→]/.test(text)
      if (inked) {
        start = start < 0 ? column : start
        blank = 0
      } else if (start >= 0) {
        blank += 1
        if (blank >= gap) {
          const end = column - blank
          // A word of one letter is a stroke as well: it stops short of the next cell.
          this.line(
            "secondary",
            "text",
            this.x(start - 0.45),
            this.y(row),
            this.x(end + 0.4),
            this.y(row),
          )
          start = -1
        }
      }
    }
  }
  /** The column of a character in a row, or -1. */
  find(row: number, pattern: RegExp): number {
    const line = this.panel.screen[this.panel.row + row] ?? []
    const cells = line.slice(this.panel.column, this.panel.column + this.panel.columns)
    return cells.findIndex((text) => pattern.test(text))
  }

  save(file: string, title: string, description: string): void {
    const { column, row, columns, rows } = this.panel
    const place = [column, row, columns, rows].join(" ")
    const svg = [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 440" width="560" height="440" data-cells="${place}" data-left="${this.x(0)}" data-top="${this.y(0)}" data-scale="${this.scale}" role="img" color="#383a42">`,
      `<title>${title}</title>`,
      `<desc>${description}</desc>`,
      `<g fill="none" stroke="currentColor" stroke-width="1">`,
      ...this.marks,
      "</g>",
      "</svg>",
    ]
    writeFileSync(
      fileURLToPath(new URL(`${file}.svg`, import.meta.url)),
      `${svg.join("\n").replaceAll("&", "&amp;")}\n`,
    )
    console.log(`drawings/${file}.svg: ${this.marks.length} marks`)
  }
}

/** Sheet 1. Two connections on one axis: the dot of the open one is full. */
function profiles(): void {
  const panel = panelOf(1, "start")
  const sheet = new Sheet(panel)
  sheet.frame()
  const r = sheet.size(cell.height * 0.28)
  const axis = sheet.find(1, /●/)
  sheet.circle("primary", "text", sheet.x(axis), sheet.y(1), r, true)
  sheet.words(1, axis + 1)
  sheet.circle("primary", "text", sheet.x(axis), sheet.y(2), r)
  sheet.words(2, axis + 1)
  sheet.save(
    "1-profiles",
    "Profiles",
    "Two connections on one axis, of which a single one is open.",
  )
}

/** Sheet 2. Tables hang from their schema, and their row counts end on one line. */
function schema(): void {
  const panel = panelOf(2, "start")
  const sheet = new Sheet(panel)
  sheet.frame()
  const last = panel.rows - 2
  for (let row = 1; row <= last; row += 1) {
    const fold = sheet.find(row, /▾/)
    if (fold >= 0) {
      const [x, y] = [sheet.x(fold), sheet.y(row)]
      const s = sheet.size(6)
      sheet.path(
        "primary",
        "text",
        `M${round(x - s)} ${round(y - s / 2)}h${2 * s}L${x} ${round(y + s)}Z`,
      )
      sheet.words(row, fold + 1)
    } else {
      sheet.words(row)
    }
  }
  sheet.save(
    "2-schema",
    "Schema",
    "Tables hang from their schema, and their row counts end on one line.",
  )
}

/** Sheet 3. Three kinds of change share one axis. */
function changes(): void {
  const panel = panelOf(3, "review")
  const sheet = new Sheet(panel)
  sheet.frame()
  const s = sheet.size(8)
  const axis = sheet.x(2)
  for (let row = 1; row <= panel.rows - 2; row += 1) {
    const text = panel.screen[panel.row + row]?.[panel.column + 2] ?? " "
    const y = sheet.y(row)
    if (!"~+-".includes(text)) {
      sheet.words(row)
      continue
    }
    if (text === "~") {
      const q = round(s / 2)
      sheet.path("primary", "text", `M${round(axis - s)} ${y}q${q} ${-s} ${s} 0t${s} 0`)
    } else {
      sheet.line("primary", "text", axis - s, y, axis + s, y)
    }
    if (text === "+") {
      sheet.line("primary", "text", axis, y - s, axis, y + s)
    }
    sheet.words(row, 3)
  }
  sheet.save(
    "3-changes",
    "Changes",
    "A changed, a new and a deleted row have their mark on one axis.",
  )
}

/** Sheet 4. The queries are inside their folder, and the report stands beside it. */
function queries(): void {
  const panel = panelOf(4, "start")
  const sheet = new Sheet(panel)
  sheet.frame()
  const s = sheet.size(8)
  for (let row = 1; row <= panel.rows - 2; row += 1) {
    const y = sheet.y(row)
    const fold = sheet.find(row, /▾/)
    const query = sheet.find(row, /◇/)
    const report = sheet.find(row, /▦/)
    if (fold >= 0) {
      const x = sheet.x(fold)
      sheet.path(
        "primary",
        "text",
        `M${round(x - s)} ${round(y - s / 2)}h${2 * s}L${x} ${round(y + s)}Z`,
      )
    } else if (query >= 0) {
      const x = sheet.x(query)
      sheet.path("primary", "text", `M${x} ${round(y - s)}l${s} ${s}l${-s} ${s}l${-s} ${-s}Z`)
    } else if (report >= 0) {
      const x = sheet.x(report)
      const side = 2 * s
      sheet.path("primary", "text", `M${round(x - s)} ${round(y - s)}h${side}v${side}h${-side}Z`)
      sheet.path("secondary", "text", `M${x} ${round(y - s)}v${side}M${round(x - s)} ${y}h${side}`)
    }
    sheet.words(row, Math.max(fold, query, report, 0) + 1)
  }
  sheet.save(
    "4-queries",
    "Queries and reports",
    "Two queries inside their folder, and a report beside it.",
  )
}

/** Sheet 5. The line of the cursor has its own number, and the others count from it. */
function sql(): void {
  const panel = panelOf(5, "start")
  const sheet = new Sheet(panel)
  sheet.frame()
  for (let row = 1; row <= panel.rows - 2; row += 1) {
    sheet.words(row)
  }
  sheet.save("5-sql", "SQL", "The numbers of the lines count from the line of the cursor.")
}

/** Sheet 6. Five tabs over one grid, whose columns hold every row. */
function results(): void {
  const panel = panelOf(6, "start")
  const sheet = new Sheet(panel)
  sheet.frame()
  const s = sheet.size(7)
  for (let row = 1; row <= panel.rows - 2; row += 1) {
    const box = sheet.find(row, /◻/)
    if (box >= 0) {
      const [x, y] = [sheet.x(box), sheet.y(row)]
      const side = round(2 * s)
      sheet.path("secondary", "text", `M${round(x - s)} ${round(y - s)}h${side}v${side}h${-side}Z`)
    }
    sheet.words(row, box + 1, panel.columns - 2, 2)
  }
  sheet.save("6-results", "Results", "Five tabs over one grid, whose columns hold every row.")
}

profiles()
schema()
changes()
queries()
sql()
results()
