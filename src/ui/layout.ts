// Where everything goes on the screen, and the frames around the panels.
import { drawBox, type Rect, truncate, widthOf, wrap } from "tui"
import {
  groupPart,
  type MainArrangement,
  type PanelLayout,
  panelPart,
  panelsIn,
  withPanelBeside,
} from "../core/index.ts"
import { type Area, put } from "./draw.ts"
import type { TabStrip } from "./panel.ts"
import { border, leastOf, numberOf, type PlacedPanel, placeLayout } from "./place-layout.ts"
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
  /** The panels that are not on the screen, besides those that the layout hides. */
  readonly hidden?: readonly PanelId[]
  /** Where the panels go, as far as the screen has room for it: the built-in layout unless given. */
  readonly layout?: PanelLayout
  /** The rows of a message that does not fit in the status line: none unless given. */
  readonly messageRows?: number
  /** How many rows the content of a panel would fill, or 0 when it does not say. */
  readonly contentRows: (id: PanelId) => number
}

/** The parts of the screen. */
export interface Layout {
  /** The visible panels, in the order of their number. */
  readonly panels: readonly PlacedPanel[]
  /** Above the status line, for a message that does not fit in it. It can have no rows. */
  readonly message: Rect
  readonly status: Rect
  readonly hints: Rect
}

/** The rows below the panels: the status line and the hint line. */
const barRows = 2

function leafOf(id: PanelId): PanelLayout {
  return panelPart(numberOf(id), false, null)
}

/** The layout of someone who changed nothing: `1/2/3/4 | 5/6`. */
export const builtInLayout: PanelLayout = groupPart(
  "row",
  [
    groupPart(
      "column",
      sidebarPanels.map((id) => leafOf(id)),
      null,
    ),
    groupPart(
      "column",
      mainPanels.map((id) => leafOf(id)),
      null,
    ),
  ],
  null,
)

/** Puts Results next to SQL, side by side or stacked, in the order they have in the layout. */
export function arrangeMain(layout: PanelLayout, arrangement: MainArrangement): PanelLayout {
  const [sql, results] = [numberOf("sql"), numberOf("results")]
  const order = panelsIn(layout, false)
  const isFirst = order.indexOf(results) < order.indexOf(sql)
  const [before, after] =
    arrangement === "stacked" ? (["above", "below"] as const) : (["left", "right"] as const)
  return withPanelBeside(layout, results, sql, isFirst ? before : after)
}

/** Whether a room is large enough for the least size of each panel of a layout. */
export function hasRoomFor(
  layout: PanelLayout,
  { columns, rows }: Rect,
  hidden: readonly PanelId[],
): boolean {
  return leastOf(layout, "row", hidden) <= columns && leastOf(layout, "column", hidden) <= rows
}

/**
 * What a room shows of a layout. When it is too small, SQL and Results are stacked, and when that is
 * not enough either, it shows the built-in layout, which fits in the smallest screen.
 */
export function layoutIn(room: Rect, layout: PanelLayout, hidden: readonly PanelId[]): PanelLayout {
  if (hasRoomFor(layout, room, hidden)) {
    return layout
  }
  const stacked = arrangeMain(layout, "stacked")
  return hasRoomFor(stacked, room, hidden) ? stacked : builtInLayout
}

/** Cuts a rect in two: that many rows, and the rows below. */
function cutRows(rect: Rect, rows: number): [above: Rect, below: Rect] {
  return [
    { ...rect, rows },
    { ...rect, y: rect.y + rows, rows: rect.rows - rows },
  ]
}

function placePanels(work: Rect, input: LayoutInput): PlacedPanel[] {
  if (input.zoomed) {
    return [{ id: input.focus, rect: work }]
  }
  const { expanded, hidden = [], layout = builtInLayout, contentRows } = input
  return placeLayout(layoutIn(work, layout, hidden), work, { expanded, hidden, contentRows })
}

/** Divides the screen. Null when it is smaller than `minimumSize`. */
export function layoutOf(screen: Rect, input: LayoutInput): Layout | null {
  if (screen.columns < minimumSize.columns || screen.rows < minimumSize.rows) {
    return null
  }
  const { messageRows = 0 } = input
  const [work, bars] = cutRows(screen, screen.rows - barRows - messageRows)
  const inside: Rect = { ...bars, x: screen.x + 1, columns: screen.columns - 2 }
  const [message, lines] = cutRows(inside, messageRows)
  const [status, hints] = cutRows(lines, 1)
  return { panels: placePanels(work, input), message, status, hints }
}

/** The place of the panels on a screen without a message. */
export function workOf(screen: Rect): Rect {
  return cutRows(screen, screen.rows - barRows)[0]
}

/** The rows that a message leaves to the panels, however long it is: they stay usable. */
const leastWorkRows = 12

/** The most rows of a message, on any screen: `:messages` shows a longer one. */
const messageLimit = 5

/** How many rows a message can take on a screen of that many rows. */
export function mostMessageRows(rows: number): number {
  return Math.max(0, Math.min(messageLimit, rows - barRows - leastWorkRows))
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

/** A tab in the border of a panel, or the mark of those that are missing on that side. */
interface PlacedTab {
  /** The tab that a click shows. For a mark, the nearest one that is missing. */
  readonly index: number
  readonly label: string
  /** From the left of the panel. */
  readonly x: number
}

/** Places the tabs that fit in the border of a panel of that many columns. */
function placeTabs({ label: name = "", titles, active }: TabStrip, columns: number): PlacedTab[] {
  const labels = titles.map((title) => ` ${title} `)
  const first = name === "" ? titleColumn : titleColumn + widthOf(name) + 1
  const room = columns - first - borderEnd
  const { start, end } = visibleTabs(labels.map(widthOf), active, room)
  const placed: PlacedTab[] = []
  let x = first
  const place = (index: number, label: string) => {
    placed.push({ index, label, x })
    x += widthOf(label)
  }
  if (start > 0) {
    place(start - 1, " …")
  }
  for (const [index, label] of labels.entries()) {
    if (index >= start && index < end) {
      place(index, label)
    }
  }
  if (end < labels.length) {
    place(end, "… ")
  }
  return placed
}

function drawTabs(area: Area, tabs: TabStrip, focused: boolean): void {
  const { theme, rect } = area
  const { label: name = "" } = tabs
  if (name !== "") {
    put(area, titleColumn, 0, `${name} `, {
      fg: focused ? theme.text : theme.muted,
      bold: focused,
    })
  }
  for (const { index, label, x } of placeTabs(tabs, rect.columns)) {
    put(
      area,
      x,
      0,
      label,
      index === tabs.active
        ? { fg: theme.onAccent, bg: focused ? theme.focus : theme.muted, bold: true }
        : { fg: theme.muted },
    )
  }
}

/** The index of the tab in a column of a panel, counted from the left of its border, or null. */
export function tabAt(tabs: TabStrip, columns: number, column: number): number | null {
  const tab = placeTabs(tabs, columns).find(
    ({ label, x }) => column >= x && column < x + widthOf(label),
  )
  return tab?.index ?? null
}

/** The panel that is drawn over a cell of the screen, border included. */
export function panelAt({ panels }: Layout, x: number, y: number): PlacedPanel | undefined {
  return panels.find(
    ({ rect }) => x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows,
  )
}

/** The place for the content of a panel: inside its border, one column away from it. */
export function contentOf({ x, y, columns, rows }: Rect): Rect {
  return { x: x + 2, y: y + 1, columns: columns - 4, rows: rows - border }
}

/** Draws the border of a panel and returns the place left for its content. */
export function drawPanelFrame(area: Area, panel: PanelFrame): Rect {
  const { frame, theme, rect } = area
  const { focused } = panel
  drawBox(frame.cells, rect, {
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
  return contentOf(rect)
}
