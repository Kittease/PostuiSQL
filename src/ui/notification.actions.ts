import { dismissNotification } from "./actions.ts"
import type { Action } from "./keymap/keymap.ts"
import type { App } from "./panel.ts"

export const order = 15

/** The key that dismisses the message shown. */
export function notificationActions({ state }: App): readonly Action[] {
  return [
    {
      id: "notification.dismiss",
      description: "dismiss the message of the status line",
      // The other messages leave by themselves.
      hint: {
        label: "dismiss",
        pinned: true,
        when: () => state.notifications.at(0)?.level === "error",
      },
      bindings: [{ context: "global", keys: "escape" }],
      run: () => dismissNotification(state),
    },
  ]
}
