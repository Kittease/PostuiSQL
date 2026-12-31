import { widthOf } from "tui"
import type { ListItem } from "../components/list.ts"
import { drawList, putLabel, type RowArea } from "../components/list-view.ts"
import { put, putMessage } from "../draw.ts"
import { lastProfile, loadLastSession } from "../last-session.ts"
import type { App, Panel, PanelArea } from "../panel.ts"
import { goToProfile, loadProfiles, profileOf, temporaryOf } from "../profiles/saved.ts"
import { connectToTemporary, isConnectedToTemporary, showTemporary } from "../profiles/temporary.ts"
import { connectTo, isConnectedTo } from "../session.ts"
import type { AppState } from "../state.ts"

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

function drawProfile(row: RowArea, state: AppState): void {
  const { theme, rect, index } = row
  // The row after those of the saved profiles is the temporary one.
  const profile = state.profiles.items[index]
  const readOnly = profile?.readOnly === true ? "RO " : ""
  const origin = profile?.scope ?? "temp"
  const at = rect.columns - widthOf(readOnly + origin)
  const connected =
    profile === undefined ? isConnectedToTemporary(state) : isConnectedTo(state, profile)
  put(row, 0, 0, connected ? "●" : "○", { fg: connected ? theme.success : theme.muted })
  putLabel(row, 2, at - 3, { bold: connected })
  const scope = put(row, at, 0, readOnly, { fg: theme.warning })
  put(row, scope, 0, origin, { fg: theme.muted })
}

function open(app: App, item: ListItem): void {
  const temporary = temporaryOf(app.state, item)
  if (temporary !== null) {
    app.run(() => connectToTemporary(app, temporary))
    return
  }
  const profile = profileOf(app.state, item)
  if (profile !== null) {
    app.run(() => connectTo(app, profile))
  }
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
  list: ({ profiles }) => profiles.list,
  openItem: open,
  start: (app) => app.run(() => start(app)),
  draw,
}
