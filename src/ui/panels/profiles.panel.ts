import { widthOf } from "tui"
import type { ListItem } from "../components/list.ts"
import { drawList, putLabel, type RowArea } from "../components/list-view.ts"
import { put, putMessage } from "../draw.ts"
import { lastProfile, loadLastSession } from "../last-session.ts"
import type { App, Panel, PanelArea } from "../panel.ts"
import { goToProfile, loadProfiles, profileOf } from "../profiles/saved.ts"
import { connectTo, isConnectedTo } from "../session.ts"
import type { AppState } from "../state.ts"

export const place = "sidebar"
export const order = 10

/** Loads the profiles, with the cursor on the one that is opened, or else on the last one used. */
async function start(app: App): Promise<void> {
  const { profiles } = app.state
  await loadLastSession(app)
  profiles.wanted ??= lastProfile(app)
  await loadProfiles(app)
  if (profiles.wanted !== null) {
    goToProfile(app.state, profiles.wanted)
  }
}

function drawProfile(row: RowArea, state: AppState): void {
  const { theme, rect, index } = row
  const profile = state.profiles.items[index]
  if (profile === undefined) {
    return
  }
  const readOnly = profile.readOnly ? "RO " : ""
  const at = rect.columns - widthOf(readOnly + profile.scope)
  const connected = isConnectedTo(state, profile)
  put(row, 0, 0, connected ? "●" : "○", { fg: connected ? theme.success : theme.muted })
  putLabel(row, 2, at - 3, { bold: connected })
  const scope = put(row, at, 0, readOnly, { fg: theme.warning })
  put(row, scope, 0, profile.scope, { fg: theme.muted })
}

function open(app: App, item: ListItem): void {
  const profile = profileOf(app.state, item)
  if (profile !== null) {
    app.run(() => connectTo(app, profile))
  }
}

function draw(area: PanelArea): void {
  const { state, theme, focused } = area
  const { status, list } = state.profiles
  if (status === "failed") {
    putMessage(area, "Could not be read", { fg: theme.error })
    return
  }
  const empty = status === "loading" ? "Loading…" : "No profiles yet"
  drawList(area, list, { focused, empty, drawRow: (row) => drawProfile(row, state) })
}

/** Panel 1: the saved connections. */
export const profilesPanel: Panel = {
  id: "profiles",
  name: "Profiles",
  contentRows: ({ profiles }) => Math.max(1, profiles.items.length),
  list: ({ profiles }) => profiles.list,
  openItem: open,
  start: (app) => app.run(() => start(app)),
  draw,
}
