// The action that opens the theme picker, and the keys that work while it is open.
import { goToEnd, goToItem, moveCursor, movePage } from "../components/list.ts"
import type { Action, Binding } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import {
  cancelPicker,
  keepPicked,
  moveInPicker,
  openPicker,
  pickerComponent,
} from "./theme-picker.ts"

function inPicker(...keys: readonly string[]): Binding[] {
  return keys.map((sequence) => ({ context: `component:${pickerComponent}`, keys: sequence }))
}

/** The actions of the theme picker. */
export function themePickerActions({ state }: App): readonly Action[] {
  return [
    {
      id: "theme.choose",
      description: "choose a theme, and see each one on the way",
      // `:theme` is enough for what is done once in a while.
      bindings: [],
      run: () => openPicker(state),
    },
    {
      id: "theme-picker.down",
      description: "show the theme below",
      hint: { label: "preview" },
      bindings: inPicker("j", "down"),
      run: ({ count }) => moveInPicker(state, (list) => moveCursor(list, count)),
    },
    {
      id: "theme-picker.up",
      description: "show the theme above",
      hint: { label: "preview" },
      bindings: inPicker("k", "up"),
      run: ({ count }) => moveInPicker(state, (list) => moveCursor(list, -count)),
    },
    {
      id: "theme-picker.half-page-down",
      description: "go half a page down in the themes",
      bindings: inPicker("ctrl+d", "pagedown"),
      run: ({ count }) => moveInPicker(state, (list) => movePage(list, count)),
    },
    {
      id: "theme-picker.half-page-up",
      description: "go half a page up in the themes",
      bindings: inPicker("ctrl+u", "pageup"),
      run: ({ count }) => moveInPicker(state, (list) => movePage(list, -count)),
    },
    {
      id: "theme-picker.top",
      description: "show the first theme, or a numbered one",
      bindings: inPicker("gg"),
      run: ({ count }) => moveInPicker(state, (list) => goToItem(list, count)),
    },
    {
      id: "theme-picker.bottom",
      description: "show the last theme, or a numbered one",
      bindings: inPicker("G"),
      run: ({ count, counted }) =>
        moveInPicker(state, (list) => (counted ? goToItem(list, count) : goToEnd(list))),
    },
    {
      id: "theme-picker.keep",
      description: "keep the theme until you quit",
      hint: { label: "keep", pinned: true },
      bindings: inPicker("enter"),
      run: () => keepPicked(state),
    },
    {
      id: "theme-picker.cancel",
      description: "go back to the theme there was before",
      hint: { label: "go back", pinned: true },
      bindings: inPicker("escape", "q", "ctrl+c"),
      run: () => cancelPicker(state),
    },
  ]
}
