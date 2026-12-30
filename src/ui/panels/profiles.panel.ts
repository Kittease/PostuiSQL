import { widthOf } from "tui"
import type { Profile } from "../../core/index.ts"
import { notify } from "../actions.ts"
import { goToItem, type ListItem, setItems } from "../components/list.ts"
import { drawList, putLabel, type RowArea } from "../components/list-view.ts"
import { put, putMessage } from "../draw.ts"
import { lastProfile, loadLastSession } from "../last-session.ts"
import type { App, Panel, PanelArea } from "../panel.ts"
import { connectTo, isConnectedTo } from "../session.ts"
import type { AppState } from "../state.ts"
import type { ProfilesState } from "./profiles.state.ts"

export const place = "sidebar"
export const order = 10

function itemOf({ scope, name }: Profile): ListItem {
  return { id: `${scope}/${name}`, label: name, kind: "item", depth: 0 }
}

function showProfiles(
  { profiles }: AppState,
  status: ProfilesState["status"],
  items: readonly Profile[],
): void {
  profiles.status = status
  profiles.items = items
  setItems(profiles.list, items.map(itemOf))
}

async function load({ state, services }: App): Promise<void> {
  try {
    const { value, problems } = await services.config.profiles.list()
    showProfiles(state, "ready", value)
    const [problem] = problems
    if (problem !== undefined) {
      notify(state, problem.message, "warning")
    }
  } catch (error) {
    showProfiles(state, "failed", [])
    throw error
  }
}

/** Loads the profiles, with the cursor on the one that is opened, or else on the last one used. */
async function start(app: App): Promise<void> {
  const { profiles } = app.state
  await loadLastSession(app)
  profiles.wanted ??= lastProfile(app)
  await load(app)
  const { wanted, items, list } = profiles
  const index = items.findIndex(
    ({ scope, name }) => scope === wanted?.scope && name === wanted.name,
  )
  if (index >= 0) {
    goToItem(list, index + 1)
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

function open(app: App, { id }: ListItem): void {
  const profile = app.state.profiles.items.find((candidate) => itemOf(candidate).id === id)
  if (profile !== undefined) {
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
