import { type Color, widthOf } from "tui"
import { currentItem } from "../components/list.ts"
import { drawList, putLabel, type RowArea } from "../components/list-view.ts"
import { connectionOfRow, describeMark } from "../connection-name.ts"
import { openInPlace } from "../connections/open.ts"
import type { ConnectionMark, OpenConnection } from "../connections.state.ts"
import { put, putMessage } from "../draw.ts"
import { lastProfile, loadLastSession } from "../last-session.ts"
import type { App, Panel, PanelArea } from "../panel.ts"
import { goToProfile, loadProfiles } from "../profiles/saved.ts"
import { isConnectedToTemporary, showTemporary } from "../profiles/temporary.ts"
import { isConnectedTo } from "../session.ts"
import type { AppState } from "../state.ts"
import type { Theme } from "../theme.ts"

export const place = "sidebar"
export const order = 10

/**
 * Loads the profiles, with the cursor on the one that is opened, or else on the last one used, or
 * else on the temporary one.
 */
async function start(app: App): Promise<void> {
  const { profiles } = app.state
  await loadLastSession(app)
  profiles.wanted ??= lastProfile(app)
  await loadProfiles(app)
  if (profiles.wanted === null || !goToProfile(app.state, profiles.wanted)) {
    showTemporary(app.state)
  }
}

/** The character for what a connection is up to, and its colour. */
function signOf(mark: ConnectionMark, { settings }: AppState, theme: Theme): [string, Color] {
  switch (mark) {
    case "question":
      return ["?", theme.warning]
    case "running":
      // In ASCII, `…` would be the `~` of the changes.
      return [settings.ui.glyphs === "ascii" ? ">" : "…", theme.focus]
    case "transaction":
      return ["T", theme.warning]
    case "queued":
      return ["~", theme.changed]
  }
}

/** The connection of a row, once several are open. */
function openOn(state: AppState, row: string): OpenConnection | undefined {
  return state.connections.items.length > 1 ? connectionOfRow(state, row) : undefined
}

function drawProfile(row: RowArea, state: AppState): void {
  const { theme, rect, index, item } = row
  // The row after those of the saved profiles is the temporary one.
  const profile = state.profiles.items[index]
  const open = openOn(state, item.id)
  const connected =
    open?.isShown ??
    (profile === undefined ? isConnectedToTemporary(state) : isConnectedTo(state, profile))
  const readOnly = profile?.readOnly === true || open?.readOnly === true ? "RO " : ""
  const origin = profile?.scope ?? "temp"
  const at = rect.columns - widthOf(readOnly + origin)
  const mark = open?.mark ?? null
  put(row, 0, 0, connected ? "●" : open === undefined ? "○" : "◐", {
    fg: connected || open !== undefined ? theme.success : theme.muted,
  })
  putLabel(row, 2, mark === null ? at - 3 : at - 5, { bold: connected })
  if (mark !== null) {
    const [sign, fg] = signOf(mark, state, theme)
    put(row, at - 2, 0, sign, { fg, bold: true })
  }
  const scope = put(row, at, 0, readOnly, { fg: theme.warning })
  put(row, scope, 0, origin, { fg: theme.muted })
}

/** Which connection the row under the cursor is, and what it is up to, in full. */
function footer(state: AppState, columns: number): string {
  const item = currentItem(state.profiles.list)
  const open = item === undefined ? undefined : openOn(state, item.id)
  if (open === undefined) {
    return ""
  }
  const { items } = state.connections
  const place = `${items.findIndex(({ id }) => id === open.id) + 1} of ${items.length}`
  if (open.mark === null) {
    return place
  }
  const words = describeMark(open.mark, open.queued)
  const whole = `${place} · ${words}`
  // The words tell what the row only has a character for. The place is also in the order of `gs`.
  return widthOf(whole) > columns ? words : whole
}

function draw(area: PanelArea): void {
  const { state, theme, focused } = area
  const { status, list } = state.profiles
  if (status === "failed" && list.items.length === 0) {
    putMessage(area, "Could not be read", { fg: theme.error })
    return
  }
  const empty = status === "loading" ? "Loading…" : "No profiles yet"
  drawList(area, list, { focused, empty, drawRow: (row) => drawProfile(row, state) })
}

/** Panel 1: the saved connections, and the one that the project gives its programs. */
export const profilesPanel: Panel = {
  id: "profiles",
  name: "Profiles",
  contentRows: ({ profiles }) => Math.max(1, profiles.list.items.length),
  footer,
  list: ({ profiles }) => profiles.list,
  openItem: openInPlace,
  start: (app) => app.run(() => start(app)),
  draw,
}
