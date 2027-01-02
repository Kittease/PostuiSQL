import { showTab } from "../actions.ts"
import type { Panel, TabStrip } from "../panel.ts"
import { reportMouse } from "../report/move.ts"
import { dashboardFooter, dashboardTitle, drawDashboard, reportContext } from "../report/view.ts"
import type { AppState } from "../state.ts"
import { activeTab, availableTabs } from "../tabs/index.ts"

export const place = "main"
export const order = 20

function tabs(state: AppState): TabStrip | null {
  if (state.report.opened !== null) {
    return null
  }
  const available = availableTabs(state)
  const active = activeTab(state).id
  return {
    titles: available.map((tab) => tab.title),
    active: available.findIndex((tab) => tab.id === active),
  }
}

/**
 * Panel 6: the tabs about the result of the statement, each one a file of `src/ui/tabs`, or the
 * report that is open.
 */
export const resultsPanel: Panel = {
  id: "results",
  name: "Results",
  names: "footer",
  title: ({ report }) => (report.opened === null ? "Results" : dashboardTitle(report.opened)),
  tabs,
  openTab: (state, index) => {
    const tab = availableTabs(state).at(index)
    if (tab !== undefined) {
      showTab(state, tab.id)
    }
  },
  footer: (state) => {
    const { opened } = state.report
    return opened === null ? (activeTab(state).footer?.(state) ?? "") : dashboardFooter(opened)
  },
  component: (state) => {
    const { opened } = state.report
    return opened === null ? (activeTab(state).component?.(state) ?? null) : reportContext(opened)
  },
  mode: (state) => (state.report.opened === null ? (activeTab(state).mode?.(state) ?? null) : null),
  list: (state) => (state.report.opened === null ? (activeTab(state).list?.(state) ?? null) : null),
  openItem: (app, item) => activeTab(app.state).openItem?.(app, item),
  mouse: (state) =>
    state.report.opened === null ? (activeTab(state).mouse?.(state) ?? null) : reportMouse,
  draw: (area) => {
    const { opened } = area.state.report
    if (opened === null) {
      activeTab(area.state).draw(area)
    } else {
      drawDashboard(area, opened, area.focused, area.state.session.connection !== null)
    }
  },
}
