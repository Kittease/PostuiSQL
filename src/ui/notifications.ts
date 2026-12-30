// How long the messages of the status line stay, and the key that dismisses them.
import type { Clock } from "../core/index.ts"
import { dismissNotification } from "./actions.ts"
import type { Action } from "./keymap/keymap.ts"
import type { App } from "./panel.ts"
import type { AppState, Notification } from "./state.ts"

/** How many milliseconds a message is shown, or null when it stays until it is dismissed. */
function lifetimeOf(level: Notification["level"]): number | null {
  return level === "error" ? null : level === "warning" ? 8000 : 4000
}

/** Lets each message go when it has been shown long enough. */
export interface NotificationTimer {
  /** Call it after each frame: the time of a message starts when it is first drawn. */
  follow: () => void
  stop: () => void
}

/** Creates the timer of the messages. `redraw` is called when one leaves. */
export function createNotificationTimer(
  state: AppState,
  clock: Clock,
  redraw: () => void,
): NotificationTimer {
  let followed: number | null = null
  let cancel = () => {}
  function stop(): void {
    cancel()
    cancel = () => {}
    followed = null
  }
  return {
    follow: () => {
      const shown = state.notifications.at(0)
      const id = shown?.id ?? null
      if (id === followed) {
        return
      }
      stop()
      followed = id
      const lifetime = shown === undefined ? null : lifetimeOf(shown.level)
      if (lifetime !== null) {
        cancel = clock.after(lifetime, () => {
          dismissNotification(state)
          redraw()
        })
      }
    },
    stop,
  }
}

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
