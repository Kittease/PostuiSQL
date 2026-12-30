import { resultsTabs } from "../../generated/tabs.ts"
import type { ResultsTab } from "../panel.ts"
import type { AppState } from "../state.ts"
import { resultsTab } from "./results.tab.ts"

/** Every tab of the results panel: those of the files named `<name>.tab.ts`. */
export { resultsTabs }

/** The tabs that exist for what is open. */
export function availableTabs(state: AppState): readonly ResultsTab[] {
  return resultsTabs.filter(
    (tab) => tab.appliesTo === undefined || tab.appliesTo(state.open, state),
  )
}

/** The tab shown: the one the user chose, or the rows when it does not exist for what is open. */
export function activeTab(state: AppState): ResultsTab {
  return availableTabs(state).find((tab) => tab.id === state.tab) ?? resultsTab
}
