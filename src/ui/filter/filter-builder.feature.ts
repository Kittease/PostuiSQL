import type { Focus } from "../keymap/keymap.ts"
import type { Feature } from "../panel.ts"
import { followConnection } from "../session.ts"
import { builderComponent } from "./builder.ts"
import { drawBuilder } from "./draw-builder.ts"

const building: Focus = { component: builderComponent, modal: true }

/** The filter builder, over the panels. While it is open, the panels get no key. */
export const filterBuilderFeature: Feature = {
  start: ({ state }) => {
    // The conditions are those of rows that went with the connection.
    followConnection(state, () => {
      state.filterBuilder = null
    })
  },
  draw: (screen, { state }) => {
    if (state.filterBuilder !== null) {
      drawBuilder(screen, state.filterBuilder)
    }
  },
  focus: ({ filterBuilder }) => (filterBuilder === null ? null : building),
  mode: () => "normal",
}
