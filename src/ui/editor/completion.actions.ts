// The keys of the list of suggestions, and the one that opens it.
import type { Action, Binding } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import {
  acceptCompletion,
  closeCompletion,
  completionComponent,
  forceCompletion,
  moveCompletion,
} from "./completion.ts"

/** After the keys of the editor. */
export const order = 32

function inList(...keys: readonly string[]): Binding[] {
  return keys.map((one) => ({
    context: `component:${completionComponent}`,
    keys: one,
    modes: ["insert"],
  }))
}

/** The actions of the completion of names. */
export function completionActions(app: App): readonly Action[] {
  const { state } = app
  return [
    {
      id: "editor.complete",
      description: "suggest names at the cursor",
      hint: { label: "suggest" },
      // Some systems and terminals keep Ctrl+Space for themselves.
      bindings: [
        { context: "component:editor", keys: "ctrl+space", modes: ["insert"] },
        { context: "component:editor", keys: "ctrl+n", modes: ["insert"] },
      ],
      run: () => forceCompletion(app),
    },
    {
      id: "completion.accept",
      description: "write the suggestion",
      hint: { label: "accept" },
      bindings: inList("tab", "enter"),
      run: () => acceptCompletion(state),
    },
    {
      id: "completion.next",
      description: "go to the next suggestion",
      hint: { label: "choose" },
      bindings: inList("ctrl+n"),
      run: () => moveCompletion(state, 1),
    },
    {
      id: "completion.previous",
      description: "go to the previous suggestion",
      hint: { label: "choose" },
      bindings: inList("ctrl+p"),
      run: () => moveCompletion(state, -1),
    },
    {
      id: "completion.close",
      description: "close the suggestions",
      hint: { label: "close" },
      bindings: inList("escape"),
      run: () => closeCompletion(state),
    },
  ]
}
