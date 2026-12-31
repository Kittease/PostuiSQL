import type { Feature } from "../panel.ts"
import { drawMessages, messagesComponent } from "./messages.ts"

/** The last messages, over the panels. While they are open, the panels get no key. */
export const messagesFeature: Feature = {
  start: ({ state, services }) => state.messages.log.start(services.clock),
  draw: (screen, { state }) => {
    if (state.messages.opened !== null) {
      drawMessages(screen, state.messages.opened)
    }
  },
  focus: ({ messages }) =>
    messages.opened === null ? null : { component: messagesComponent, modal: true },
}
