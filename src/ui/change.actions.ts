// The keys that change the queue from the interface.
import { focusPanel, notify } from "./actions.ts"
import { changesFromCursor } from "./changes.ts"
import { confirm, select } from "./components/dialog.ts"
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

/** Writes how many changes there are: `1 change`, `3 changes`. */
export function countChanges(count: number): string {
  return count === 1 ? "1 change" : `${count} changes`
}

async function discardAll(app: App): Promise<void> {
  const { queue } = app.state
  const { length } = queue.changes
  if (length === 0) {
    notify(app.state, "There is nothing to discard.")
    return
  }
  const agreed = await confirm(app, {
    title: "Discard all",
    message: `Drop ${countChanges(length)} from the queue? Nothing was written to the database. Undo brings them back.`,
    yes: "Discard",
  })
  if (agreed) {
    queue.discardAll()
  }
}

/** Asks what to do with the queued changes, then quits, shows them or stays. */
async function askBeforeQuitting(app: App): Promise<void> {
  const { state } = app
  const answer = await select(app, {
    title: "Quit",
    message: `${countChanges(state.queue.changes.length)} not written to the database yet.`,
    options: [
      { value: "apply", label: "Review and apply them" },
      { value: "discard", label: "Discard them and quit" },
      { value: "stay", label: "Stay" },
    ],
  })
  if (answer === "apply") {
    focusPanel(state, "changes")
  } else if (answer === "discard") {
    state.queue.discardAll()
    // Not `close`: the other guards have not been asked.
    app.quit()
  }
}

/** Keeps the interface open while changes are queued, and asks what to do with them. */
export function guardQueue(app: App): void {
  app.guardQuit(() => {
    if (app.state.queue.changes.length === 0) {
      return true
    }
    app.run(() => askBeforeQuitting(app))
    return false
  })
}

/** The actions on the queue of changes. */
export function changeActions(app: App): readonly Action[] {
  const { state } = app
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
      id: "queue.discard-all",
      description: "discard every change, after a confirmation",
      hint: { label: "discard all" },
      bindings: [{ context: "panel:changes", keys: "D" }],
      run: () => app.run(() => discardAll(app)),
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
