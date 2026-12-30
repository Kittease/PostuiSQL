import type { Detail } from "./detail.ts"

/** The whole value of a cell, while it is open over the panels. */
export type DetailState = Detail | null

/** No value is open when the app starts. */
export function createDetailState(): DetailState {
  return null
}
