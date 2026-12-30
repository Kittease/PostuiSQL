import type { Panel } from "../panel.ts"
import { changesPanel } from "./changes.ts"
import { profilesPanel } from "./profiles.ts"
import { queriesPanel } from "./queries.ts"
import { resultsPanel } from "./results.ts"
import { schemaPanel } from "./schema.ts"
import { sqlPanel } from "./sql.ts"

/** Every panel, in the order of its number, from 1. */
export const panels: readonly Panel[] = [
  profilesPanel,
  schemaPanel,
  changesPanel,
  queriesPanel,
  sqlPanel,
  resultsPanel,
]
