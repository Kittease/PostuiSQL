import { notify } from "./actions.ts"
import { cancelAction, cancelBusy } from "./busy.ts"
import type { Action, Focus, Mode } from "./keymap/keymap.ts"
import { displayKeys } from "./keymap/keys.ts"
import type { App } from "./panel.ts"

export const order = 50

/** The key that cancels what is running. */
export function busyActions(app: App): readonly Action[] {
  const { state, keymap } = app
  const modes: readonly Mode[] = ["normal", "insert", "visual", "command"]
  return [
    {
      id: cancelAction,
      description: "cancel what is running",
      bindings: [
        { context: "global", keys: "ctrl+c", modes },
        // What is over the panels hides the global keys, but not that something is running.
        { context: "component:help", keys: "ctrl+c" },
        { context: "component:detail", keys: "ctrl+c" },
        { context: "component:review", keys: "ctrl+c" },
      ],
      run: () => {
        if (cancelBusy(state)) {
          return
        }
        if (state.busy.length > 0) {
          notify(state, "This cannot be cancelled. Wait for it to end.")
          return
        }
        const behind = state.connections.items.find(
          ({ isShown, mark }) => !isShown && mark === "running",
        )
        const nothing =
          behind === undefined
            ? "Nothing is running."
            : `Nothing is running here. Go to ${behind.name} to cancel what runs there.`
        // In the editor, the key that quits records a macro.
        const isKept = state.focus === "sql" && state.help === null
        const focus: Focus = isKept ? { panel: "sql", component: "editor" } : {}
        const quit = keymap.reachable("normal", focus).find(({ action }) => action === "app.quit")
        const how =
          quit === undefined
            ? " Type :q in normal mode to quit."
            : ` Press ${displayKeys(quit.chords)} to quit.`
        notify(state, `${nothing}${how}`)
      },
    },
  ]
}
