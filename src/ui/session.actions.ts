// The keys that act on the connection.
import type { Action } from "./keymap/keymap.ts"
import type { App } from "./panel.ts"
import { disconnect } from "./session.ts"

/** The key that disconnects. `Enter`, which connects, is the one that opens an item of a list. */
export function sessionActions(app: App): readonly Action[] {
  return [
    {
      id: "session.disconnect",
      description: "close the connection",
      hint: { label: "disconnect", when: () => app.state.session.connection !== null },
      bindings: [{ context: "panel:profiles", keys: "x" }],
      run: () => app.run(() => disconnect(app)),
    },
  ]
}
