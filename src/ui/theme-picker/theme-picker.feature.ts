import { goToLine, moveCursor } from "../components/list.ts"
import type { Focus } from "../keymap/keymap.ts"
import type { Feature, FeatureMouse } from "../panel.ts"
import { drawPicker, placeOf } from "./draw.ts"
import { moveInPicker, pickerComponent } from "./theme-picker.ts"

const choosing: Focus = { component: pickerComponent, modal: true }

const mouse: FeatureMouse = {
  click: ({ state, screen }, x, y) => {
    const { list } = placeOf(screen(), state.settings)
    const isInside =
      x >= list.x && x < list.x + list.columns && y >= list.y && y < list.y + list.rows
    if (!isInside) {
      return null
    }
    moveInPicker(state, (themes) => goToLine(themes, y - list.y))
    return "enter"
  },
  // One theme at a time, whatever a turn of the wheel moves elsewhere: each one is to be seen.
  scroll: ({ state }, distance) =>
    moveInPicker(state, (themes) => moveCursor(themes, Math.sign(distance))),
}

/** The theme picker, over the panels. While it is open, the panels get no key. */
export const themePickerFeature: Feature = {
  draw: (screen, { state }) => {
    if (state.themePicker !== null) {
      drawPicker(screen, state, state.themePicker)
    }
  },
  focus: ({ themePicker }) => (themePicker === null ? null : choosing),
  mode: () => "normal",
  mouse,
}
