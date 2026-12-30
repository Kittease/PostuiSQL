// The keys of the list of what can be put in the cell being edited.
import type { Action, Binding } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { cellSuggestionsComponent } from "./cell-editor.ts"

/** Next to the keys of the editor of cells. */
export const order = 39

/** The actions of the suggestions in a cell. The editor gets the keys they have no use for. */
export function cellSuggestionsActions({ state }: App): readonly Action[] {
  const inList = (keys: string): Binding[] => [
    { context: `component:${cellSuggestionsComponent}`, keys, modes: ["insert"] },
  ]
  /** Without a suggestion to accept, `Tab` and `Esc` do what they do in any cell. */
  const hasNone = () => (state.cellEditor?.suggestions.highlighted ?? -1) < 0
  return [
    {
      id: "cell-suggestions.accept",
      description: "put the suggested value in the cell",
      hint: { label: "accept" },
      bindings: inList("tab"),
      yields: hasNone,
      run: () => {
        state.cellEditor?.accept()
      },
    },
    {
      id: "cell-suggestions.next",
      description: "go to the next suggested value",
      hint: { label: "choose" },
      bindings: inList("ctrl+n"),
      run: () => state.cellEditor?.suggestions.move(1),
    },
    {
      id: "cell-suggestions.previous",
      description: "go to the previous suggested value",
      hint: { label: "choose" },
      bindings: inList("ctrl+p"),
      run: () => state.cellEditor?.suggestions.move(-1),
    },
    {
      id: "cell-suggestions.close",
      description: "close the suggested values",
      hint: { label: "close" },
      bindings: inList("escape"),
      yields: hasNone,
      run: () => state.cellEditor?.suggestions.close(),
    },
  ]
}
