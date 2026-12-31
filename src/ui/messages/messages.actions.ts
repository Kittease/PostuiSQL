// The key that shows the last messages, and those that work while they are open.
import { scrollActions } from "../detail/scroll-keys.ts"
import type { Action } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { messagesComponent, openMessages } from "./messages.ts"

/** After the key that dismisses a message. */
export const order = 16

/** The actions of the last messages. */
export function messagesActions({ state }: App): readonly Action[] {
  const context = `component:${messagesComponent}` as const
  return [
    {
      id: "messages.open",
      description: "show the last messages",
      bindings: [{ context: "global", keys: "g<" }],
      run: () => openMessages(state),
    },
    ...scrollActions({
      component: messagesComponent,
      noun: "the list",
      current: () => state.messages.opened,
    }),
    {
      id: "messages.close",
      description: "close the messages",
      hint: { label: "close", pinned: true },
      bindings: [
        { context, keys: "escape" },
        { context, keys: "q" },
      ],
      run: () => {
        state.messages.opened = null
      },
    },
  ]
}
