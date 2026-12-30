import type { Feature } from "../panel.ts"
import { detailComponent } from "./detail.ts"
import { drawDetail } from "./draw.ts"

/** The whole value of a cell, over the panels. While it is open, the panels get no key. */
export const detailFeature: Feature = {
  draw: (screen, { state }) => {
    if (state.detail !== null) {
      drawDetail(screen, state.detail)
    }
  },
  focus: ({ detail }) => (detail === null ? null : { component: detailComponent, modal: true }),
}
