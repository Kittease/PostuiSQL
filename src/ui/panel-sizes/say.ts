// The messages about the layout. Each one leaves as soon as the screen says something else: the few
// seconds that a message stays are enough to show the panel that it calls hidden.
import type { Rect } from "tui"
import { notify } from "../actions.ts"
import type { AppState } from "../state.ts"

/** A message about the layout, while it can still be in the status line. */
export interface LayoutMessage {
  /** That of the notification. */
  readonly id: number
  /** Whether it is still true, on a screen of that size. It is asked before each frame. */
  readonly isTrue: (screen: Rect) => boolean
  /** Called when it leaves before the user could read it. */
  readonly missed: () => void
}

/**
 * Shows a message about the layout, as `notify` does, until it is no longer true.
 *
 * @param isTrue must be cheap, and true now.
 * @param missed what to do when it stops being true while it waits behind another message.
 */
export function say(
  state: AppState,
  message: string,
  isTrue: LayoutMessage["isTrue"],
  missed: LayoutMessage["missed"] = () => {},
): void {
  const { panelSizes } = state
  notify(state, message)
  // The same message is not repeated: the one that is there then follows what is true now.
  const id = state.notifications.findLast((one) => one.message === message)?.id
  if (id !== undefined) {
    const others = panelSizes.said.filter((one) => one.id !== id)
    panelSizes.said = [...others, { id, isTrue, missed }]
  }
}

/**
 * Removes every message about the layout, before another connection is shown: they are about the
 * panels, not about the connection that is left. What is still true is said again there.
 */
export function dropSaid(state: AppState): void {
  const { panelSizes } = state
  const { said } = panelSizes
  panelSizes.said = []
  state.notifications = state.notifications.filter(({ id }) => !said.some((one) => one.id === id))
  for (const { missed } of said) {
    missed()
  }
}

/** Removes the messages about the layout that are no longer true, and leaves all the others. */
export function dropUntrue(state: AppState, screen: Rect): void {
  const { panelSizes } = state
  if (panelSizes.said.length === 0) {
    return
  }
  const first = state.notifications.at(0)?.id
  const waiting = panelSizes.said.filter(({ id }) =>
    state.notifications.some((one) => one.id === id),
  )
  const untrue = waiting.filter(({ isTrue }) => !isTrue(screen))
  panelSizes.said = waiting.filter(({ id }) => !untrue.some((one) => one.id === id))
  state.notifications = state.notifications.filter(({ id }) => !untrue.some((one) => one.id === id))
  for (const { id, missed } of untrue) {
    if (id !== first) {
      missed()
    }
  }
}
