// The theme picker: the built-in themes in a list over the panels. The whole app is drawn in the one
// under the cursor, until the user keeps it or goes back. No file changes.
import { type ThemeName, themeNames } from "../../core/index.ts"
import { notify, setTheme } from "../actions.ts"
import {
  createList,
  currentItem,
  goToId,
  type ListItem,
  type ListState,
  setItems,
} from "../components/list.ts"
import type { AppState } from "../state.ts"

/** The component that has the keys while the picker is open. */
export const pickerComponent = "theme-picker"

/** The themes to choose from, open over the panels. */
export interface ThemePicker {
  /** The theme to go back to. */
  readonly before: ThemeName
  /** The themes, with their name as id. */
  readonly list: ListState
}

/** Opens the picker on the theme in use. */
export function openPicker(state: AppState): void {
  const before = state.settings.ui.theme
  const list = createList()
  setItems(
    list,
    themeNames.map((name): ListItem => ({ id: name, label: name, kind: "item", depth: 0 })),
  )
  goToId(list, before)
  state.themePicker = { before, list }
}

/** The theme under the cursor. */
function pickedTheme({ before, list }: ThemePicker): ThemeName {
  const id = currentItem(list)?.id
  return themeNames.find((name) => name === id) ?? before
}

/** Moves the cursor of the picker, and shows the app in the theme that is then under it. */
export function moveInPicker(state: AppState, move: (list: ListState) => void): void {
  const picker = state.themePicker
  if (picker !== null) {
    move(picker.list)
    setTheme(state, pickedTheme(picker))
  }
}

/** Closes the picker with the theme under the cursor, and says how to have it the next time. */
export function keepPicked(state: AppState): void {
  const picker = state.themePicker
  if (picker !== null) {
    const name = pickedTheme(picker)
    setTheme(state, name)
    state.themePicker = null
    // What to write comes first: the status line cuts the end of a long message.
    notify(state, `Write theme = "${name}" under [ui] in config.toml to keep it.`, "success")
  }
}

/** Closes the picker and puts back the theme there was before. */
export function cancelPicker(state: AppState): void {
  const picker = state.themePicker
  if (picker !== null) {
    setTheme(state, picker.before)
    state.themePicker = null
  }
}
