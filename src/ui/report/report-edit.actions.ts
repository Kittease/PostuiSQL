// The keys that create a report and change the one that is open.
import type { Action, Hint, Invocation } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { createReport } from "./create.ts"
import { addBlock, editBlock, moveInRow, moveToRow, removeBlock, widenBlock } from "./edit.ts"
import type { OpenedReport } from "./report.state.ts"
import { reportComponent } from "./view.ts"

// After the keys that move, open and refresh, which matter more when there is no room for all.
export const order = 110

/** The action of the Queries panel, and those on the block under the cursor. */
export function reportEditActions(app: App): readonly Action[] {
  const { state } = app
  function inReport(
    name: string,
    description: string,
    keys: string,
    hint: Hint,
    run: (opened: OpenedReport, invocation: Invocation) => void,
  ): Action {
    return {
      id: `report.${name}`,
      description,
      hint,
      bindings: [{ context: `component:${reportComponent}`, keys }],
      run: (invocation) => {
        const { opened } = state.report
        if (opened !== null) {
          run(opened, invocation)
        }
      },
    }
  }
  const blocks = () => state.report.opened?.blocks.length ?? 0
  const onBlock = (label: string): Hint => ({ label, when: () => blocks() > 0 })
  const move: Hint = { label: "move the block", when: () => blocks() > 1 }
  const width: Hint = { label: "width", when: () => blocks() > 1 }
  return [
    {
      id: "queries.new-report",
      description: "create a report",
      hint: { label: "new report", short: "new" },
      bindings: [{ context: "panel:queries", keys: "R" }],
      run: () => app.run(() => createReport(app)),
    },
    inReport("add-block", "add a block to the report", "a", { label: "add a block" }, (opened) =>
      app.run(() => addBlock(app, opened)),
    ),
    inReport("edit-block", "edit the block", "e", onBlock("edit"), (opened) =>
      app.run(() => editBlock(app, opened)),
    ),
    inReport("remove-block", "remove the block", "dd", onBlock("remove"), (opened) =>
      app.run(() => removeBlock(app, opened)),
    ),
    inReport("move-left", "move the block to the left", "H", move, (opened, { count }) =>
      moveInRow(app, opened, -count),
    ),
    inReport("move-down", "move the block to a row below", "J", move, (opened, { count }) =>
      moveToRow(app, opened, count),
    ),
    inReport("move-up", "move the block to a row above", "K", move, (opened, { count }) =>
      moveToRow(app, opened, -count),
    ),
    inReport("move-right", "move the block to the right", "L", move, (opened, { count }) =>
      moveInRow(app, opened, count),
    ),
    inReport("narrower", "make the block narrower", "<", width, (opened, { count }) =>
      widenBlock(app, opened, -count),
    ),
    inReport("wider", "make the block wider", ">", width, (opened, { count }) =>
      widenBlock(app, opened, count),
    ),
  ]
}
