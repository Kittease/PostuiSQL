import type { ResultsTab } from "../panel.ts"
import type { AppState } from "../state.ts"
import { chartTab } from "./chart.ts"
import { explainTab } from "./explain.ts"
import { relationsTab } from "./relations.ts"
import { resultsTab } from "./results.ts"
import { structureTab } from "./structure.ts"

/** Every tab of the results panel, in the order of the strip. */
export const resultsTabs: readonly ResultsTab[] = [
  resultsTab,
  structureTab,
  chartTab,
  explainTab,
  relationsTab,
]

/** The tabs that exist for what is open. */
export function availableTabs(state: AppState): readonly ResultsTab[] {
  return resultsTabs.filter((tab) => tab.appliesTo === undefined || tab.appliesTo(state.open))
}

/** The tab shown: the one the user chose, or the rows when it does not exist for what is open. */
export function activeTab(state: AppState): ResultsTab {
  return availableTabs(state).find((tab) => tab.id === state.tab) ?? resultsTab
}
