// The drawings and the messages of docs/layout.md. The page is written by hand, but not these: each
// is a block of code after a comment that says what to type, and is made by the app itself, on the
// data of `postuisql --demo`. Write them again with: npm run docs -- docs/layout.md
//
//   <!-- screen 120x30: :layout 5 | 6, g5 -->
//     The whole screen after these commands and keys.
//   <!-- plans 120x30: g5; Ctrl+w H; Ctrl+w J -->
//     Where the panels are after `g5`, then after each of the others, each time from there.
//   <!-- messages 120x30: g5; Ctrl+w 5 x; Ctrl+w 7 x -->
//     What the app says after each of the others, each time from there.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { loadSettings, settingsFileName } from "../src/config/settings.ts"
import { createFakeServices } from "../src/core/fakes/index.ts"
import { type Settings, writePanelLayout } from "../src/core/index.ts"
import { openSample } from "../src/ui/demo.ts"
import { chosenLayout } from "../src/ui/panel-sizes/arrangement.ts"
import { numberOf } from "../src/ui/place-layout.ts"
import { openUiTest, type UiTest } from "../test/helpers/ui.ts"

/** The page, from the root of the repository. */
export const layoutPage = "docs/layout.md"

/** A panel on the screen, with its border. */
interface Box {
  readonly panel: number
  readonly x: number
  readonly y: number
  readonly columns: number
  readonly rows: number
}

/** The keys that `press` names otherwise than the documents do. */
const named: Record<string, string> = {
  Enter: "enter",
  Esc: "escape",
  Space: "space",
  Tab: "tab",
}

/** The key presses of keys as the documents write them: `10 Ctrl+w >`, `g5`. */
function pressesOf(keys: string): string[] {
  return keys.split(" ").flatMap((word) => {
    if (word.startsWith("Ctrl+")) {
      return [word.toLowerCase()]
    }
    return named[word] ?? [...word]
  })
}

/** Types a command, or presses keys, and waits for what they start. */
async function follow(ui: UiTest, step: string): Promise<void> {
  if (step.startsWith(":")) {
    ui.press(":")
    ui.terminal.type(step.slice(1))
    ui.press("enter")
  } else {
    ui.press(...pressesOf(step))
  }
  await ui.settle()
}

/** The settings that the first example of `config.toml` in the page gives. */
export function settingsOf(page: string): { value: Settings; problems: string[] } {
  const example = /^```toml\n(.*?)^```$/ms.exec(page)?.[1] ?? ""
  const directory = mkdtempSync(join(tmpdir(), "postuisql-"))
  try {
    writeFileSync(join(directory, settingsFileName), example)
    const { value, problems } = loadSettings({ user: directory, repo: undefined })
    return { value, problems: problems.map(({ message }) => message) }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

/** Opens the demo at a size, and follows steps separated by commas. */
async function open(settings: Settings, size: string, steps: string): Promise<UiTest> {
  const [columns = 0, rows = 0] = size.split("x").map(Number)
  const services = createFakeServices()
  services.config.loadedSettings = { value: settings, problems: [] }
  const ui = openUiTest({ columns, rows, services })
  await ui.settle()
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  for (const step of steps.split(",").map((one) => one.trim())) {
    if (step !== "") {
      await follow(ui, step)
    }
  }
  ui.update((state) => {
    state.notifications = []
  })
  return ui
}

/** The panels that are on the screen, found by the numbers in their borders. */
function boxesOf(ui: UiTest): Box[] {
  const screen = ui.terminal.screen()
  return [1, 2, 3, 4, 5, 6].flatMap((panel) => {
    const at = ui.terminal.find(`╭─ ${panel} `)
    if (at === null) {
      return []
    }
    const { x, y }: { x: number; y: number } = at
    const columns = (screen[y] ?? "").indexOf("╮", x) + 1 - x
    const rows = screen.findIndex((line, row) => row > y && line.charAt(x) === "╰") + 1 - y
    return [{ panel, x, y, columns, rows }]
  })
}

/** How many columns and rows of the screen one character of a plan stands for. */
const scale = { columns: 5, rows: 4 }
/** The least columns and rows inside a panel of a plan: its number has to be readable. */
const least = { columns: 3, rows: 1 }

/** Where the borders of a plan are, for those of the screen: each part keeps a readable size. */
function placesOf(edges: readonly number[], by: number, atLeast: number): Map<number, number> {
  const sorted = [...new Set(edges)].sort((one, other) => one - other)
  const places = new Map<number, number>()
  let at = 0
  for (const [index, edge] of sorted.entries()) {
    const before = sorted[index - 1]
    at += before === undefined ? 0 : Math.max(atLeast, Math.round((edge - before) / by) - 1) + 1
    places.set(edge, at)
  }
  return places
}

/** The characters of borders that go up (1), right (2), down (4) and left (8). */
const lines: Record<number, string> = {
  3: "└",
  5: "│",
  6: "┌",
  7: "├",
  9: "┘",
  10: "─",
  11: "┴",
  12: "┐",
  13: "┤",
  14: "┬",
  15: "┼",
}

/** A small drawing of the panels on the screen, with a star in the one that has the focus. */
function planOf(ui: UiTest): string[] {
  const boxes = boxesOf(ui)
  const xs = placesOf(
    boxes.flatMap(({ x, columns }) => [x, x + columns]),
    scale.columns,
    least.columns,
  )
  const ys = placesOf(
    boxes.flatMap(({ y, rows }) => [y, y + rows]),
    scale.rows,
    least.rows,
  )
  const width = Math.max(...xs.values()) + 1
  const height = Math.max(...ys.values()) + 1
  const ways = Array.from({ length: height }, () => Array.from({ length: width }, () => 0))
  const texts = new Map<string, string>()
  const add = (x: number, y: number, way: number) => {
    const row = ways[y]
    if (row !== undefined) {
      row[x] = (row[x] ?? 0) | way
    }
  }
  for (const { panel, x, y, columns, rows } of boxes) {
    const [left = 0, right = 0] = [xs.get(x), xs.get(x + columns)]
    const [top = 0, bottom = 0] = [ys.get(y), ys.get(y + rows)]
    for (let at = left; at < right; at++) {
      for (const row of [top, bottom]) {
        add(at, row, 2)
        add(at + 1, row, 8)
      }
    }
    for (let at = top; at < bottom; at++) {
      for (const column of [left, right]) {
        add(column, at, 4)
        add(column, at + 1, 1)
      }
    }
    texts.set(`${left + 2},${top + 1}`, String(panel))
    if (panel === numberOf(ui.app.state.focus)) {
      texts.set(`${left + 3},${top + 1}`, "*")
    }
  }
  return ways.map((row, y) =>
    row.map((way, x) => texts.get(`${x},${y}`) ?? lines[way] ?? " ").join(""),
  )
}

/** Puts texts of several lines side by side. */
function sideBySide(texts: readonly (readonly string[])[]): string[] {
  const height = Math.max(...texts.map((text) => text.length))
  const widths = texts.map((text) => Math.max(...text.map((line) => line.length)))
  return Array.from({ length: height }, (_, row) =>
    texts
      .map((text, index) => (text[row] ?? "").padEnd(widths[index] ?? 0))
      .join("   ")
      .trimEnd(),
  )
}

const lineOf = (ui: UiTest) => writePanelLayout(chosenLayout(ui.app.state))

/** What a comment of the page asks for, as lines. */
async function drawingOf(
  settings: Settings,
  kind: string,
  size: string,
  steps: string,
): Promise<string[]> {
  const [start = "", ...then] = steps.split(";").map((one) => one.trim())
  const first = await open(settings, size, start)
  if (kind === "screen") {
    return first.terminal.screen().map((line) => line.trimEnd())
  }
  if (kind === "plans") {
    const plans = [["before", ...planOf(first), lineOf(first)]]
    for (const step of then) {
      const ui = await open(settings, size, `${start}, ${step}`)
      plans.push([step, ...planOf(ui), lineOf(ui)])
    }
    return sideBySide(plans)
  }
  const messages: string[] = []
  for (const step of then) {
    const ui = await open(settings, size, start)
    await follow(ui, step)
    const said = ui.app.state.notifications.map(({ message }) => message)
    if (said.length !== 1) {
      throw new Error(`"${step}" after "${start}" must give one message, not ${said.length}.`)
    }
    messages.push(step, `  ${said.join("")}`)
  }
  return messages
}

/** Each drawing of the page: the comment, and the block of code after it. */
const drawing = /^<!-- (screen|plans|messages) (\d+x\d+):(.*?)-->\n```text\n.*?^```$/gms

/** How many drawings a page has, to know that none was written in another way. */
export function countDrawings(page: string): number {
  return [...page.matchAll(drawing)].length
}

/** The page with its drawings and its messages made again. */
export async function withDrawings(page: string): Promise<string> {
  process.env.TZ = "UTC"
  const { value: settings } = settingsOf(page)
  let result = ""
  let end = 0
  for (const match of page.matchAll(drawing)) {
    const [text, kind = "", size = "", steps = ""] = match
    const made = await drawingOf(settings, kind, size, steps)
    const comment = text.slice(0, text.indexOf("\n"))
    result += `${page.slice(end, match.index)}${comment}\n\`\`\`text\n${made.join("\n")}\n\`\`\``
    end = match.index + text.length
  }
  return result + page.slice(end)
}

/** The page of the repository, with its drawings made again. */
export function layoutDocument(): Promise<string> {
  return withDrawings(
    readFileSync(fileURLToPath(new URL(`../${layoutPage}`, import.meta.url)), "utf8"),
  )
}
