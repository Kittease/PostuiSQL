import type { Feature } from "../panel.ts"
import { followConnection } from "../session.ts"
import { dropPlan } from "./explain.ts"

/** The plan goes with the connection it was read on. */
export const explainFeature: Feature = {
  start: ({ state }) => followConnection(state, () => dropPlan(state)),
}
