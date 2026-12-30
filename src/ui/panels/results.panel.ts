import type { Panel, TabStrip } from "../panel.ts"
import type { AppState } from "../state.ts"
import { activeTab, availableTabs } from "../tabs/index.ts"

export const place = "main"
export const order = 20

function tabs(state: AppState): TabStrip {
  const available = availableTabs(state)
  const active = activeTab(state).id
  return {
    titles: available.map((tab) => tab.title),
    active: available.findIndex((tab) => tab.id === active),
  }
}

/** Panel 6: the tabs about the result of the statement. Each one is a file of `src/ui/tabs`. */
export const resultsPanel: Panel = {
  id: "results",
  name: "Results",
  tabs,
  footer: (state) => activeTab(state).footer?.(state) ?? "",
  component: (state) => activeTab(state).component?.(state) ?? null,
  mode: (state) => activeTab(state).mode?.(state) ?? null,
  draw: (area) => activeTab(area.state).draw(area),
}
