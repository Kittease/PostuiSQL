// What the borders, Profiles and the status line say of a connection, once several are open. With one,
// nothing here adds a character to the screen.
import { truncate, widthOf } from "tui"
import type { ConnectionMark, OpenConnection } from "./connections.state.ts"
import { footerRoom, titleRoom } from "./layout.ts"
import type { Panel, TabStrip } from "./panel.ts"
import type { AppState } from "./state.ts"

/** Separates the texts of a border. */
const separator = " · "

/** The connection on the screen when it is not the only one, or null. */
function shownAmongSeveral({ connections: { items } }: AppState): OpenConnection | null {
  return items.length > 1 ? (items.find(({ isShown }) => isShown) ?? null) : null
}

/** The connection that a row of Profiles stands for, or that is opening its profile. */
export function connectionOfRow(
  { connections }: AppState,
  row: string,
): OpenConnection | undefined {
  return connections.items.find((one) => (one.row ?? one.next) === row)
}

/** The place of the connection on the screen among several, as in ` 1/2`, or an empty string. */
export function connectionNumber({ connections: { items } }: AppState): string {
  return items.length > 1 ? ` ${items.findIndex(({ isShown }) => isShown) + 1}/${items.length}` : ""
}

/** What a connection is up to, in words. */
export function describeMark(mark: ConnectionMark, queued: number): string {
  switch (mark) {
    case "question":
      return "waits for an answer"
    case "running":
      return "running"
    case "transaction":
      return "transaction open"
    case "queued":
      return `${queued} queued`
  }
}

/**
 * Writes `before · name RO · after` for that many columns. The name is what is cut, and never `RO`.
 * It keeps at least half of the room, so what is after it can still be too long.
 */
function nameBetween(
  before: string,
  { name, readOnly }: OpenConnection,
  after: string,
  columns: number,
): string {
  const start = before === "" ? "" : before + separator
  const end = after === "" ? "" : separator + after
  const badge = readOnly ? " RO" : ""
  const room = columns - widthOf(start + badge)
  const shown = truncate(name, Math.max(0, room - widthOf(end), room >> 1))
  return start + (shown + badge).trimStart() + end
}

/** What is written in the border of a panel, besides its number. */
export interface BorderTexts {
  readonly title: string
  /** Replaces the title. */
  readonly tabs: TabStrip | null
  readonly footer: string
}

/** The tabs with the connection before them, which leaves room for the one that is shown. */
function nameTabs(tabs: TabStrip, connection: OpenConnection, room: number): TabStrip {
  const { label = "", titles, active } = tabs
  // The space after the name, those around the title, and the marks of the tabs that are missing.
  const kept = widthOf(titles[active] ?? "") + 7
  const named = nameBetween(label, connection, "", Math.max(room - kept, room >> 1))
  return { label: named, titles, active }
}

/** The texts in the border of a panel of that many columns, with its connection if it names it. */
export function borderTexts(panel: Panel, state: AppState, columns: number): BorderTexts {
  const connection = panel.names === undefined ? null : shownAmongSeveral(state)
  const title = panel.title?.(state) ?? panel.name
  const tabs = panel.tabs?.(state) ?? null
  const footer = panel.footer?.(state, footerRoom(columns)) ?? ""
  const room = titleRoom(columns)
  if (connection === null) {
    return { title: truncate(title, room - 1), tabs, footer }
  }
  if (panel.names === "footer") {
    const named = nameBetween("", connection, footer, footerRoom(columns))
    return { title: truncate(title, room - 1), tabs, footer: named }
  }
  const at = title.indexOf(separator)
  const [before, after] =
    at < 0 ? [title, ""] : [title.slice(0, at), title.slice(at + separator.length)]
  return {
    title: truncate(nameBetween(before, connection, after, room), room),
    tabs: tabs === null ? null : nameTabs(tabs, connection, room),
    footer,
  }
}
