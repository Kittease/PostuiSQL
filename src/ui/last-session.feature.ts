import { rememberTable } from "./last-session.ts"
import type { Feature } from "./panel.ts"

/** Keeps what is open for the next time, when the interface closes. */
export const lastSessionFeature: Feature = { stop: rememberTable }
