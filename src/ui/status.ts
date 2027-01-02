// The two lines at the bottom of the screen, and the message above them when it is long.
import { type Color, clusterAt, clusterEnd, truncate, widthOf, wrap } from "tui"
import { nameOf } from "./buffers/buffers.ts"
import { isReadOnly } from "./capability.ts"
import { connectionNumber } from "./connection-name.ts"
import { type Area, put } from "./draw.ts"
import type { Mode } from "./keymap/keymap.ts"
import { describeProfile } from "./profile-name.ts"
import { describeConnection } from "./session.ts"
import type { AppState, Notification } from "./state.ts"
import { messageColor, type Theme } from "./theme.ts"

/** What is open in the main pane, or null. */
function openName({ report, open }: AppState): string | null {
  return report.opened?.title ?? (open === null ? null : nameOf(open))
}

function colorOf(level: Notification["level"], theme: Theme): Color {
  return level === "info" ? theme.muted : messageColor(theme, level, theme.background)
}

function colorOfMode(mode: Mode, theme: Theme): Color {
  return mode === "insert" ? theme.success : mode === "command" ? theme.warning : theme.focus
}

/** The texts of the status line before the notification, and the columns they need. */
interface StatusTexts {
  /** The column after the mode. */
  readonly from: number
  readonly profile: string
  /** Which connection it is among several, or an empty string. */
  readonly number: string
  readonly open: string
  readonly badge: string
  readonly queued: string
  /** The columns of the badge and of the count, which must not be missed. */
  readonly kept: number
  /** The columns of everything after the mode. */
  readonly wanted: number
}

function textsOf(state: AppState, mode: Mode): StatusTexts {
  const profile = describeProfile(state) ?? "not connected"
  const number = connectionNumber(state)
  const name = openName(state)
  const open = name === null ? "" : ` › ${name}`
  const badge = isReadOnly(state) ? " READ-ONLY " : ""
  const { length } = state.queue.changes
  const queued = length === 0 ? "" : `${length} queued`
  const kept = [badge, queued].reduce((sum, part) => sum + (part === "" ? 0 : 2 + widthOf(part)), 0)
  const from = widthOf(mode) + 3
  const wanted = widthOf(profile + number + open) + kept
  return { from, profile, number, open, badge, queued, kept, wanted }
}

/** What follows a message: how many others wait behind it. */
function waitingText({ notifications }: AppState): string {
  const waiting = notifications.length - 1
  return waiting <= 0 ? "" : ` +${waiting}`
}

/**
 * The columns of the status line for a message and how many wait behind it. When the names do not
 * fit next to it, each side gets at least half of the line.
 */
function roomForMessage(columns: number, { from, wanted }: StatusTexts): number {
  return Math.max(columns - from - wanted - 2, (columns - from) >> 1)
}

/** What ends a message that is longer than the most rows it can have. */
const restOfMessage = "  :messages shows the rest"

/**
 * The rows of the first notification when it does not fit in the status line, or none when it does.
 * The keys typed so far do not count: the panels must not move while a sequence is typed.
 *
 * @param columns the width of the status line.
 * @param most how many rows it can have.
 */
export function messageLines(
  state: AppState,
  mode: Mode,
  columns: number,
  most: number,
): readonly string[] {
  const message = state.notifications.at(0)?.message
  if (message === undefined || most <= 0) {
    return []
  }
  const more = widthOf(waitingText(state))
  const isShort =
    !message.includes("\n") &&
    widthOf(message) + more <= roomForMessage(columns, textsOf(state, mode))
  if (isShort) {
    return []
  }
  const width = Math.max(1, columns - more)
  const lines = wrap(message, width).map((line) => line.trimEnd())
  if (lines.length <= most) {
    return lines
  }
  return lines.slice(0, most).map((line, index) => {
    const start = truncate(`${line}…`, Math.max(1, width - widthOf(restOfMessage)))
    return index === most - 1 ? start + restOfMessage : line
  })
}

/** Draws the rows of `messageLines`, with how many messages wait behind this one. */
export function drawMessage(area: Area, state: AppState, lines: readonly string[]): void {
  const { theme } = area
  const notification = state.notifications.at(0)
  if (notification === undefined) {
    return
  }
  const fg = colorOf(notification.level, theme)
  let end = 0
  for (const [row, line] of lines.entries()) {
    end = put(area, 0, row, line, { fg })
  }
  put(area, end, lines.length - 1, waitingText(state), { fg: theme.muted })
}

/** Writes the parts of a description that fit in that many columns, the first ones first. */
function drawDescription(area: Area, column: number, parts: readonly string[], end: number): void {
  let shown = ""
  for (const part of parts) {
    const longer = shown === "" ? part : `${shown} · ${part}`
    if (widthOf(longer) > end - column) {
      break
    }
    shown = longer
  }
  put(area, column, 0, shown, { fg: area.theme.muted })
}

/**
 * Draws the status line: the mode, the profile and its database when it is another, which connection
 * it is when several are open, what is open, how many changes are queued, the keys typed so far, and
 * the first notification. Where the profile is connected to is only there when there is room left.
 *
 * @param isApart whether the notification has rows of its own, which `drawMessage` draws.
 */
export function drawStatus(
  area: Area,
  state: AppState,
  mode: Mode,
  pending: string,
  isApart: boolean,
): void {
  const { theme, rect } = area
  put(area, 0, 0, ` ${mode.toUpperCase()} `, {
    fg: theme.onAccent,
    bg: colorOfMode(mode, theme),
    bold: true,
  })
  const texts = textsOf(state, mode)
  const { from, profile, number, open, badge, queued, kept } = texts
  const pendingWidth = pending === "" ? 0 : 2 + widthOf(pending)
  const notification = state.notifications.at(0)
  let right = rect.columns
  if (notification !== undefined && !isApart) {
    // The names give their place to the keys typed so far, not the message. Not the badge and the
    // count, which must not be missed.
    const half = (rect.columns - from) >> 1
    const leftByKeys = Math.max(half, rect.columns - from - kept - pendingWidth - 2)
    const room = Math.min(roomForMessage(rect.columns, texts), leftByKeys)
    const more = waitingText(state)
    const message = truncate(notification.message, room - widthOf(more))
    const column = rect.columns - widthOf(message + more)
    const after = put(area, column, 0, message, { fg: colorOf(notification.level, theme) })
    put(area, after, 0, more, { fg: theme.muted })
    right = column - 2
  }

  const end = right - pendingWidth
  if (pending !== "") {
    put(area, right - widthOf(pending), 0, pending, { bold: true })
  }

  const names = end - from - kept
  // The number stays when the name is cut.
  const shownProfile = truncate(profile, Math.max(0, names - widthOf(number)))
  let column = put(area, from, 0, truncate(shownProfile + number, Math.max(0, names)), {
    fg: state.profile === null ? theme.muted : theme.text,
    bold: state.profile !== null,
  })
  column = put(area, column, 0, truncate(open, Math.max(0, from + names - column)), {
    fg: theme.muted,
  })
  if (badge !== "") {
    column = put(area, column + 2, 0, badge, {
      fg: theme.onAccent,
      bg: theme.warning,
      bold: true,
    })
  }
  if (queued !== "") {
    column = put(area, column + 2, 0, queued, { fg: theme.changed, bold: true })
  }
  const free = right < rect.columns || pending !== "" ? end - 2 : end
  drawDescription(area, column + 2, describeConnection(state), free)
}

/**
 * Draws what is being typed in place of the hint line, with the cursor after `prompt`.
 *
 * @param rest what is typed after the cursor.
 * @param hint what can be typed next.
 */
export function drawPrompt(area: Area, prompt: string, rest = "", hint = ""): void {
  const { frame, rect } = area
  // The cursor is where the user types, so the start is what is cut.
  let shown = prompt
  while (widthOf(shown) >= rect.columns) {
    shown = shown.slice(clusterEnd(clusterAt(shown, 0)))
  }
  const end = put(area, 0, 0, shown)
  put(area, put(area, end, 0, rest), 0, hint, { fg: area.theme.muted })
  frame.cursor = { x: rect.x + end, y: rect.y, shape: "bar" }
}

/** Draws the hint line: the hints, and what is running on the right. */
export function drawHints(area: Area, hints: string, running: string): void {
  put(area, 0, 0, hints, { fg: area.theme.muted })
  put(area, area.rect.columns - widthOf(running), 0, running, { fg: area.theme.focus })
}
