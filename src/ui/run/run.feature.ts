import { contentOf } from "../buffers/buffers.ts"
import type { Feature } from "../panel.ts"

/** Stops reading the rows once the interface has closed. */
export const runFeature: Feature = {
  // A count that runs would keep the server busy, and the program open.
  stop: ({ state }) => {
    for (const buffer of state.buffers.list) {
      contentOf(state, buffer).grid?.close()
    }
  },
}
