// The keys of the report that is open.
import type { Direction } from "../actions.ts"
import type { Action, Hint, Invocation } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { blockBeside, linesOf } from "./layout.ts"
import { closeReport, type OpenedReport } from "./report.state.ts"
import { openBlock, refreshReport } from "./report.ts"
import { reportComponent } from "./view.ts"

/** Moves to the block on that side, as many times as the count. */
function moveBlock(opened: OpenedReport, direction: Direction, count: number): void {
  const blocks = opened.blocks.map(({ block }) => block)
  const lines = linesOf(blocks, opened.columns)
  for (let step = 0; step < count; step++) {
    const next = blockBeside(lines, opened.focused, direction)
    if (next === opened.focused) {
      return
    }
    opened.focused = next
  }
}

/** The actions of a report. */
export function reportActions(app: App): readonly Action[] {
  const { state } = app
  function inReport(
    name: string,
    description: string,
    keys: readonly string[],
    hint: Hint,
    run: (opened: OpenedReport, invocation: Invocation) => void,
  ): Action {
    return {
      id: `report.${name}`,
      description,
      hint,
      bindings: keys.map((one) => ({ context: `component:${reportComponent}`, keys: one })),
      run: (invocation) => {
        const { opened } = state.report
        if (opened !== null) {
          run(opened, invocation)
        }
      },
    }
  }
  const move: Hint = { label: "move" }
  const moveTo = (direction: Direction, name: string, where: string, arrow: string) =>
    inReport(name, `go to the block ${where}`, [direction, arrow], move, (opened, { count }) =>
      moveBlock(opened, direction, count),
    )
  const close = inReport(
    "close",
    "close the report",
    ["escape"],
    { label: "close", pinned: true, when: () => state.notifications.at(0)?.level !== "error" },
    () => closeReport(state),
  )
  // The first Escape is for the error of the status line.
  close.yields = () => state.notifications.at(0)?.level === "error"
  return [
    moveTo("h", "left", "on the left", "left"),
    moveTo("j", "down", "below", "down"),
    moveTo("k", "up", "above", "up"),
    moveTo("l", "right", "on the right", "right"),
    inReport(
      "open-query",
      "open the query of the block in the SQL panel",
      ["enter"],
      { label: "open the query" },
      (opened) => app.run(() => openBlock(app, opened)),
    ),
    inReport(
      "refresh",
      "run the queries of the report again",
      ["r"],
      { label: "refresh" },
      (opened) => refreshReport(app, opened),
    ),
    close,
  ]
}
