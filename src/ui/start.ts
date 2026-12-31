// What the interface does first when it is opened on a profile or on a server.
import type { Profile } from "../core/index.ts"
import { focusPanel } from "./actions.ts"
import { loadLastSession } from "./last-session.ts"
import type { App } from "./panel.ts"
import { isShown } from "./panel-sizes/arrangement.ts"
import { connectTo, connectToServer, type UnsavedServer } from "./session.ts"

/** What the interface is opened on. */
export type Start =
  | { readonly kind: "profile"; readonly profile: Profile }
  | { readonly kind: "server"; readonly server: UnsavedServer }

/**
 * Connects, with the focus on the Schema panel. When that fails or the user gives up, the focus
 * goes to the profiles, unless the user moved it. Neither is shown when the layout hides it.
 */
export async function openStart(app: App, start: Start): Promise<void> {
  const { state } = app
  if (isShown(state, "schema")) {
    focusPanel(state, "schema")
  }
  if (start.kind === "profile") {
    const { scope, name } = start.profile
    state.profiles.wanted = { scope, name }
  }
  // Read before connecting, which looks in it for the table to open again.
  await loadLastSession(app)
  try {
    if (start.kind === "profile") {
      await connectTo(app, start.profile)
    } else {
      await connectToServer(app, start.server)
    }
  } finally {
    if (state.profile === null && state.focus === "schema" && isShown(state, "profiles")) {
      focusPanel(state, "profiles")
    }
  }
}
