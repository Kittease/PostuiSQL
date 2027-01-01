import { contentOf } from "../buffers/buffers.ts"
import type { Feature } from "../panel.ts"

/** Stops reading the rows once their workspace has closed. */
export const runFeature: Feature = {
  // A count that runs would keep the server busy, and the program open.
  close: ({ state }) => {
    for (const buffer of state.buffers.list) {
      contentOf(state, buffer).grid?.close()
    }
  },
}
