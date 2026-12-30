// The two lines at the bottom of the screen.
import { type Color, clusterAt, clusterEnd, truncate, widthOf } from "tui"
import { visible } from "../core/index.ts"
import { isReadOnly } from "./capability.ts"
import { type Area, put } from "./draw.ts"
import type { Mode } from "./keymap/keymap.ts"
import { describeProfile } from "./profile-name.ts"
import { describeConnection } from "./session.ts"
import type { AppState, Notification, OpenObject } from "./state.ts"
import type { Theme } from "./theme.ts"

function nameOf(open: OpenObject): string {
  return open.kind === "table"
    ? `${open.relation.schema}.${open.relation.name}`
    : open.kind === "query"
      ? open.title
      : visible(open.name)
}

/** What is open in the main pane, or null. */
function openName({ report, open }: AppState): string | null {
  return report.opened?.title ?? (open === null ? null : nameOf(open))
}

function colorOf(level: Notification["level"], theme: Theme): Color {
  return level === "info" ? theme.muted : theme[level]
}

function colorOfMode(mode: Mode, theme: Theme): Color {
  return mode === "insert" ? theme.success : mode === "command" ? theme.warning : theme.focus
}

/**
 * Writes the notification on the right, with how many wait behind it, and returns the columns left
 * for the rest.
 */
function drawNotification(
  area: Area,
  notification: Notification,
  waiting: number,
  from: number,
  wanted: number,
): number {
  const { theme, rect } = area
  // When both do not fit, each side gets at least half of the line: an error must stay readable.
  const room = Math.max(rect.columns - from - wanted - 2, (rect.columns - from) >> 1)
  const more = waiting === 0 ? "" : ` +${waiting}`
  const message = truncate(notification.message, room - widthOf(more))
  const column = rect.columns - widthOf(message + more)
  const end = put(area, column, 0, message, { fg: colorOf(notification.level, theme) })
  put(area, end, 0, more, { fg: theme.muted })
  return column - 2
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
 * Draws the status line: the mode, the profile and its database when it is another, what is open, how many changes are queued, the
 * keys typed so far, and the first notification. Where the profile is connected to is only there
 * when there is room left.
 */
export function drawStatus(area: Area, state: AppState, mode: Mode, pending: string): void {
  const { theme, rect } = area
  const from =
    put(area, 0, 0, ` ${mode.toUpperCase()} `, {
      fg: theme.onAccent,
      bg: colorOfMode(mode, theme),
      bold: true,
    }) + 1

  const profile = describeProfile(state) ?? "not connected"
  const name = openName(state)
  const open = name === null ? "" : ` › ${name}`
  const badge = isReadOnly(state) ? " READ-ONLY " : ""
  const { length } = state.queue.changes
  const queued = length === 0 ? "" : `${length} queued`
  // The badge and the count are what must not be missed, so the names are the ones to be cut.
  const kept = [badge, queued].reduce((sum, part) => sum + (part === "" ? 0 : 2 + widthOf(part)), 0)
  const pendingWidth = pending === "" ? 0 : 2 + widthOf(pending)
  const wanted = widthOf(profile + open) + kept + pendingWidth
  const notification = state.notifications.at(0)
  const right =
    notification === undefined
      ? rect.columns
      : drawNotification(area, notification, state.notifications.length - 1, from, wanted)

  const end = right - pendingWidth
  if (pending !== "") {
    put(area, right - widthOf(pending), 0, pending, { bold: true })
  }

  const names = end - from - kept
  const shownProfile = truncate(profile, Math.max(0, names))
  let column = put(area, from, 0, shownProfile, {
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
