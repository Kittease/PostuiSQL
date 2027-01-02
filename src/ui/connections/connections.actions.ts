// The keys that open a connection beside the others, and that go from one to another.
import { currentItem } from "../components/list.ts"
import type { Action } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { cycleConnection, goToConnection, openBeside } from "./open.ts"

/** After the key that disconnects, before those that change the profiles. */
export const order = 105

/** Opening a profile beside the others, and going to the next connection or to the previous one. */
export function connectionsActions(app: App): readonly Action[] {
  const { state } = app
  return [
    {
      id: "connection.open-beside",
      description: "open the profile beside the others",
      // With one connection, the line of hints stays as it is. The help has it.
      hint: { label: "open beside", when: () => state.connections.items.length > 1 },
      bindings: [{ context: "panel:profiles", keys: "o" }],
      run: () => {
        const item = currentItem(state.profiles.list)
        if (item !== undefined) {
          openBeside(app, item)
        }
      },
    },
    {
      id: "connection.next",
      description: "go to the next connection, or to a number",
      bindings: [{ context: "global", keys: "gs" }],
      run: ({ count, counted }) => {
        if (counted) {
          goToConnection(app, count)
        } else {
          cycleConnection(app, 1)
        }
      },
    },
    {
      id: "connection.previous",
      description: "go to the previous connection",
      bindings: [{ context: "global", keys: "gS" }],
      run: ({ count }) => cycleConnection(app, -count),
    },
  ]
}
