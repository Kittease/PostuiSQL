// Where everything goes on the screen, and the frames around the panels.
import { drawBox, type Rect, split, truncate, widthOf, wrap } from "tui"
import { type Area, put } from "./draw.ts"
import type { TabStrip } from "./panel.ts"
import { mainPanels, type PanelId, type SidebarPanelId, sidebarPanels } from "./state.ts"

/** The smallest screen the panels fit in. */
export const minimumSize = { columns: 60, rows: 16 } as const

/** What the layout depends on, besides the size of the screen. */
export interface LayoutInput {
  readonly focus: PanelId
  /** The sidebar panel to expand when there is no room for all of them. */
  readonly expanded: SidebarPanelId
  /** Whether the focused panel takes the place of all the others. */
  readonly zoomed: boolean
  /** The panels that are not on the screen, whose place the others of the main pane take. */
  readonly hidden?: readonly PanelId[]
  /** How many rows the content of a panel would fill, or 0 when it does not say. */
  readonly contentRows: (id: PanelId) => number
}

/** A panel on the screen, border included. */
export interface PlacedPanel {
  readonly id: PanelId
  readonly rect: Rect
}

/** The parts of the screen. */
export interface Layout {
  /** The visible panels, in the order of their number. */
  readonly panels: readonly PlacedPanel[]
  readonly status: Rect
  readonly hints: Rect
}

/** The rows a border takes, above and below the content. */
const border = 2

/** From this height of the work area, the whole sidebar is open. Below, one panel is. */
const tallWorkArea = 32

function sidebarColumns(columns: number): number {
  return columns >= 120 ? 34 : columns >= 96 ? 30 : 26
}

function sidebarSizes(rows: number, input: LayoutInput): number[] {
  if (rows < tallWorkArea) {
    return sidebarPanels.map((id) => (id === input.expanded ? -1 : border + 1))
  }
  const profiles = Math.min(border + Math.max(1, input.contentRows("profiles")), rows >> 2)
  return sidebarPanels.map((id) => (id === "profiles" ? profiles : id === "schema" ? -2 : -1))
}

function sqlRows(rows: number, input: LayoutInput): number {
  const wanted = Math.max(8, border + input.contentRows("sql"))
  return Math.max(5, Math.min(wanted, Math.floor(rows * 0.4)))
}

/** Cuts a rect in two: that many rows, and the rows below. */
function cutRows(rect: Rect, rows: number): [above: Rect, below: Rect] {
  return [
    { ...rect, rows },
    { ...rect, y: rect.y + rows, rows: rect.rows - rows },
  ]
}

/** Cuts a rect in two: that many columns, and the columns to their right. */
function cutColumns(rect: Rect, columns: number): [left: Rect, right: Rect] {
  return [
    { ...rect, columns },
    { ...rect, x: rect.x + columns, columns: rect.columns - columns },
  ]
}

function placePanels(work: Rect, input: LayoutInput): PlacedPanel[] {
  if (input.zoomed) {
    return [{ id: input.focus, rect: work }]
  }
  const [side, main] = cutColumns(work, sidebarColumns(work.columns))
  const sidebar = split(side, "rows", sidebarSizes(work.rows, input))
  const sql = sqlRows(main.rows, input)
  const shown = mainPanels.filter((id) => input.hidden?.includes(id) !== true)
  const pane = split(
    main,
    "rows",
    shown.map((id) => (id === "sql" ? sql : -1)),
  )
  const placed: PlacedPanel[] = []
  for (const [index, id] of sidebarPanels.entries()) {
    const rect = sidebar[index]
    if (rect !== undefined) {
      placed.push({ id, rect })
    }
  }
  for (const [index, id] of shown.entries()) {
    const rect = pane[index]
    if (rect !== undefined) {
      placed.push({ id, rect })
    }
  }
  return placed
}

/** Divides the screen. Null when it is smaller than `minimumSize`. */
export function layoutOf(screen: Rect, input: LayoutInput): Layout | null {
  if (screen.columns < minimumSize.columns || screen.rows < minimumSize.rows) {
    return null
  }
  const [work, bars] = cutRows(screen, screen.rows - 2)
  const [status, hints] = cutRows({ ...bars, x: screen.x + 1, columns: screen.columns - 2 }, 1)
  return { panels: placePanels(work, input), status, hints }
}

/** Says that the screen is too small, in the middle of it. */
export function drawTooSmall(area: Area): void {
  const { columns, rows } = area.rect
  const message = `PostuiSQL needs a terminal of at least ${minimumSize.columns}x${minimumSize.rows}. This one is ${columns}x${rows}: make it larger.`
  const lines = wrap(message, Math.max(1, columns))
  const top = Math.max(0, (rows - lines.length) >> 1)
  for (const [index, line] of lines.entries()) {
    put(area, Math.max(0, (columns - widthOf(line)) >> 1), top + index, line)
  }
}

/** What is written in the border of a panel. */
export interface PanelFrame {
  readonly number: number
  readonly title: string
  /** Replaces the title. */
  readonly tabs: TabStrip | null
  readonly footer: string
  readonly focused: boolean
}

/** The columns of the border before the title: the corner, a line, and the number in spaces. */
const titleColumn = 5

/** The columns of the border after a title or a footer: a line and the corner. */
const borderEnd = 2

/**
 * Picks the tabs to show when they do not all fit: the active one, and as many as possible of
 * those around it. Two columns are kept on each side where some are missing.
 */
function visibleTabs(widths: readonly number[], active: number, room: number) {
  let start = 0
  let end = widths.length
  const fits = () => {
    const shown = widths.slice(start, end).reduce((sum, width) => sum + width, 0)
    return shown + (start > 0 ? 2 : 0) + (end < widths.length ? 2 : 0) <= room
  }
  while (!fits() && end > active + 1) {
    end--
  }
  while (!fits() && start < active) {
    start++
  }
  return { start, end }
}

function drawTabs(area: Area, { titles, active }: TabStrip, focused: boolean): void {
  const { theme, rect } = area
  const labels = titles.map((title) => ` ${title} `)
  const room = rect.columns - titleColumn - borderEnd
  const { start, end } = visibleTabs(labels.map(widthOf), active, room)
  let column = titleColumn
  if (start > 0) {
    column = put(area, column, 0, " …", { fg: theme.muted })
  }
  for (const [index, label] of labels.entries()) {
    if (index < start || index >= end) {
      continue
    }
    column = put(
      area,
      column,
      0,
      label,
      index === active
        ? { fg: theme.onAccent, bg: focused ? theme.focus : theme.muted, bold: true }
        : { fg: theme.muted },
    )
  }
  if (end < labels.length) {
    put(area, column, 0, "… ", { fg: theme.muted })
  }
}

/** Draws the border of a panel and returns the place left for its content. */
export function drawPanelFrame(area: Area, panel: PanelFrame): Rect {
  const { frame, theme, rect } = area
  const { focused } = panel
  const inner = drawBox(frame.cells, rect, {
    border: "rounded",
    style: frame.styles.style({
      bg: theme.background,
      fg: focused ? theme.focus : theme.border,
    }),
  })
  put(area, 2, 0, ` ${panel.number} `, { fg: focused ? theme.focus : theme.muted, bold: focused })
  if (panel.tabs !== null) {
    drawTabs(area, panel.tabs, focused)
  } else {
    const title = truncate(panel.title, rect.columns - titleColumn - borderEnd - 1)
    put(area, titleColumn, 0, `${title} `, {
      fg: focused ? theme.text : theme.muted,
      bold: focused,
    })
  }
  if (panel.footer !== "") {
    const footer = ` ${truncate(panel.footer, rect.columns - 2 * borderEnd - 2)} `
    const column = rect.columns - borderEnd - widthOf(footer)
    put(area, column, rect.rows - 1, footer, { fg: theme.muted })
  }
  return { x: inner.x + 1, y: inner.y, columns: inner.columns - 2, rows: inner.rows }
}
