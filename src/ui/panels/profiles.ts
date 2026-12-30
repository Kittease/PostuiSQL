import { truncate, widthOf } from "tui"
import { notify } from "../actions.ts"
import { put, putMessage } from "../draw.ts"
import type { App, Panel, PanelArea } from "../panel.ts"

async function load({ state, services }: App): Promise<void> {
  try {
    const { value, problems } = await services.config.profiles.list()
    state.profiles = { status: "ready", items: value }
    const [problem] = problems
    if (problem !== undefined) {
      notify(state, problem.message, "warning")
    }
  } catch (error) {
    state.profiles = { status: "failed", items: [] }
    throw error
  }
}

function draw(area: PanelArea): void {
  const { state, theme, rect } = area
  const { status, items } = state.profiles
  if (status === "loading") {
    putMessage(area, "Loading…")
  } else if (status === "failed") {
    putMessage(area, "Could not be read", { fg: theme.error })
  } else if (items.length === 0) {
    putMessage(area, "No profiles yet")
  }
  for (const [row, profile] of items.entries()) {
    const badge = profile.readOnly ? `RO ${profile.scope}` : profile.scope
    const at = rect.columns - widthOf(badge)
    const connected = state.profile?.scope === profile.scope && state.profile.name === profile.name
    put(area, 0, row, connected ? "●" : "○", { fg: connected ? theme.success : theme.muted })
    put(area, 2, row, truncate(profile.name, Math.max(0, at - 3)), { bold: connected })
    put(area, at, row, badge, { fg: theme.muted })
  }
}

/** Panel 1: the saved connections. */
export const profilesPanel: Panel = {
  id: "profiles",
  title: () => "Profiles",
  contentRows: ({ profiles }) => Math.max(1, profiles.items.length),
  start: (app) => app.run(() => load(app)),
  draw,
}
