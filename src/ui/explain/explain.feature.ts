import type { Feature } from "../panel.ts"
import { followConnection } from "../session.ts"
import { dropPlans } from "./explain.ts"

/** The plans go with the connection they were read on. */
export const explainFeature: Feature = {
  start: ({ state }) => followConnection(state, () => dropPlans(state)),
}
