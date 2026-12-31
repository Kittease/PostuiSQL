import type { ThemePicker } from "./theme-picker.ts"

/** The list of the themes, while the user chooses one. */
export type ThemePickerState = ThemePicker | null

/** The list is closed when the app starts. */
export function createThemePickerState(): ThemePickerState {
  return null
}
