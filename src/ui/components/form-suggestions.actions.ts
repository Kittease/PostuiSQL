// The keys of the list of what can be put in a field of a form.
import type { Action, Binding } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { focusedField, moveField, moveSuggestion, openedDialog, takeSuggestion } from "./dialog.ts"
import { formSuggestionsComponent } from "./form-suggestions.ts"

/** Next to the keys of the dialogs. */
export const order = 25

/** The actions of the suggestions in a field. The form gets the keys they have no use for. */
export function formSuggestionsActions({ state }: App): readonly Action[] {
  const inList = (keys: string): Binding[] => [
    { context: `component:${formSuggestionsComponent}`, keys, modes: ["insert"] },
  ]
  const suggestions = () => focusedField(openedDialog(state))?.suggestions ?? null
  /** Without a suggestion to take, `Tab` and `Esc` do what they do in any form. */
  const hasNone = () => (suggestions()?.highlighted ?? -1) < 0
  return [
    {
      id: "form-suggestions.accept",
      description: "put the suggestion in the field",
      hint: { label: "take" },
      bindings: inList("tab"),
      yields: hasNone,
      run: () => {
        const dialog = openedDialog(state)
        if (dialog?.kind === "form") {
          takeSuggestion(dialog)
          moveField(dialog, 1)
        }
      },
    },
    {
      id: "form-suggestions.next",
      description: "go to the next suggestion for the field",
      hint: { label: "choose" },
      bindings: inList("ctrl+n"),
      run: () => moveSuggestion(state, 1),
    },
    {
      id: "form-suggestions.previous",
      description: "go to the previous suggestion for the field",
      hint: { label: "choose" },
      bindings: inList("ctrl+p"),
      run: () => moveSuggestion(state, -1),
    },
    {
      id: "form-suggestions.close",
      description: "close the suggestions for the field",
      hint: { label: "close" },
      bindings: inList("escape"),
      yields: hasNone,
      run: () => suggestions()?.close(),
    },
  ]
}
