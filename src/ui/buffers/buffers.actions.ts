// The keys that go from one buffer to another.
import { notify } from "../actions.ts"
import type { Action, Hint } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { cycleBuffer, showBuffer } from "./buffers.ts"
import { walkJumps } from "./jumps.ts"

/** After the keys of the editor, which come first in the hints. */
export const order = 40

/** Going to the next buffer, to the previous one, or back to those shown before. */
export function buffersActions(app: App): readonly Action[] {
  const { state } = app
  const hint: Hint = {
    label: "buffers",
    panel: "sql",
    when: () => state.buffers.list.length > 1,
  }
  /** Says that there is nowhere to go, or gives false. */
  const isAlone = () => {
    if (state.buffers.list.length > 1) {
      return false
    }
    notify(state, "No other buffer is open. Type :new to open one.")
    return true
  }
  return [
    {
      id: "buffer.next",
      description: "go to the next buffer, or to a number",
      hint,
      bindings: [{ context: "global", keys: "gt" }],
      run: ({ count, counted }) => {
        if (isAlone()) {
          return
        }
        if (!counted) {
          cycleBuffer(state, 1)
          return
        }
        const buffer = state.buffers.list.at(count - 1)
        if (buffer === undefined) {
          notify(state, `There is no buffer ${count}. Type :ls to see them.`, "warning")
        } else {
          showBuffer(state, buffer.id)
        }
      },
    },
    {
      id: "buffer.previous",
      description: "go to the previous buffer",
      hint,
      bindings: [{ context: "global", keys: "gT" }],
      run: ({ count }) => {
        if (!isAlone()) {
          cycleBuffer(state, -count)
        }
      },
    },
    {
      id: "buffer.back",
      description: "go back to what was shown before",
      bindings: [{ context: "global", keys: "ctrl+o" }],
      run: ({ count }) => {
        if (!walkJumps(app, -count)) {
          notify(state, "There is no earlier buffer to go back to.")
        }
      },
    },
    {
      id: "buffer.forward",
      description: "go forward again, after going back",
      bindings: [
        { context: "global", keys: "ctrl+i" },
        // Without the keyboard protocol of kitty, a terminal sends Ctrl+I as Tab.
        { context: "global", keys: "gi" },
      ],
      run: ({ count }) => {
        if (!walkJumps(app, count)) {
          notify(state, "There is no later buffer to go forward to.")
        }
      },
    },
  ]
}
