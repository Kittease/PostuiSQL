// The keys that change the queue from the interface.
import { notify } from "./actions.ts"
import { changesFromCursor } from "./changes.ts"
import type { Action } from "./keymap/keymap.ts"
import type { App } from "./panel.ts"

/** Does a step that many times, and no more once it has no effect. Returns how many times it did. */
function repeat(count: number, step: () => boolean): number {
  let done = 0
  while (done < count && step()) {
    done++
  }
  return done
}

/** The actions on the queue of changes. */
export function changeActions({ state }: App): readonly Action[] {
  const { queue } = state
  return [
    {
      id: "queue.drop",
      description: "drop the change, and leave its row as it was",
      hint: { label: "drop" },
      bindings: [{ context: "panel:changes", keys: "x" }],
      run: ({ count }) => {
        for (const { id } of changesFromCursor(state, count)) {
          queue.drop(id)
        }
      },
    },
    {
      id: "queue.undo",
      description: "undo the last step of the queue",
      hint: { label: "undo", panel: "changes" },
      bindings: [
        { context: "panel:changes", keys: "u" },
        { context: "component:grid", keys: "u" },
      ],
      run: ({ count }) => {
        if (repeat(count, () => queue.undo()) === 0) {
          notify(state, "There is nothing to undo.")
        }
      },
    },
    {
      id: "queue.redo",
      description: "redo the step of the queue that was undone",
      hint: { label: "redo", panel: "changes" },
      bindings: [
        { context: "panel:changes", keys: "ctrl+r" },
        { context: "component:grid", keys: "ctrl+r" },
      ],
      run: ({ count }) => {
        if (repeat(count, () => queue.redo()) === 0) {
          notify(state, "There is nothing to redo.")
        }
      },
    },
  ]
}
