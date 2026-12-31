// The keys of the report that is open.
import type { Direction } from "../actions.ts"
import type { TableScroll } from "../charts/scrolled-table.ts"
import { scrollActions } from "../detail/scroll-keys.ts"
import type { Action, Binding, Hint, Invocation } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { moveBlock, zoomBeside } from "./move.ts"
import { closeReport, type OpenedReport } from "./report.state.ts"
import { openBlock, refreshReport } from "./report.ts"
import { blockComponent, reportComponent } from "./view.ts"

/** The keys that work among the blocks, and on the one that is shown alone. */
const everywhere = [reportComponent, blockComponent]

/** The actions of a report. */
export function reportActions(app: App): readonly Action[] {
  const { state } = app
  function inReport(
    name: string,
    description: string,
    keys: readonly string[],
    hint: Hint,
    run: (opened: OpenedReport, invocation: Invocation) => void,
    components: readonly string[] = [reportComponent],
  ): Action {
    return {
      id: `report.${name}`,
      description,
      hint,
      bindings: components.flatMap((component) =>
        keys.map((one): Binding => ({ context: `component:${component}`, keys: one })),
      ),
      run: (invocation) => {
        const { opened } = state.report
        if (opened !== null) {
          run(opened, invocation)
        }
      },
    }
  }
  const hasBlocks = () => (state.report.opened?.blocks.length ?? 0) > 0
  const move: Hint = { label: "move", when: hasBlocks }
  const moveTo = (direction: Direction, name: string, where: string, arrow: string) =>
    inReport(name, `go to the block ${where}`, [direction, arrow], move, (opened, { count }) =>
      moveBlock(opened, direction, count),
    )
  const hasError = () => state.notifications.at(0)?.level === "error"
  const close = inReport(
    "close",
    "close the report",
    ["escape"],
    { label: "close", pinned: true, when: () => !hasError() },
    () => closeReport(state),
  )
  // The first Escape is for the error of the status line.
  close.yields = hasError
  const showBlocks = inReport(
    "show-blocks",
    "show all the blocks again",
    ["escape"],
    { label: "all blocks", pinned: true, when: () => !hasError() },
    (opened) => {
      opened.zoom = null
    },
    [blockComponent],
  )
  showBlocks.yields = hasError
  const scrolled = () => state.report.opened?.scrolled() ?? null
  const scroll: Hint = { label: "scroll", when: () => scrolled() !== null }
  const scrollTo = (
    name: string,
    description: string,
    keys: readonly string[],
    run: (table: TableScroll, count: number) => void,
    hint?: Hint,
  ): Action => {
    const made: Action = {
      id: `${blockComponent}.${name}`,
      description,
      bindings: keys.map((one): Binding => ({ context: `component:${blockComponent}`, keys: one })),
      run: ({ count }) => {
        const table = scrolled()
        if (table !== null) {
          run(table, count)
        }
      },
    }
    if (hint !== undefined) {
      made.hint = hint
    }
    return made
  }
  const others: Hint = {
    label: "next/previous",
    short: "blocks",
    when: () => (state.report.opened?.blocks.length ?? 0) > 1,
  }
  return [
    moveTo("h", "left", "on the left", "left"),
    moveTo("j", "down", "below", "down"),
    moveTo("k", "up", "above", "up"),
    moveTo("l", "right", "on the right", "right"),
    inReport(
      "open-query",
      "open the query of the block in the SQL panel",
      ["enter"],
      { label: "open the query", short: "query", when: hasBlocks },
      (opened) => openBlock(state, opened),
      everywhere,
    ),
    inReport(
      "zoom-block",
      "show the block full screen, or all blocks",
      ["z"],
      { label: "full screen", when: () => hasBlocks() && state.report.opened?.zoom === null },
      (opened) => {
        if (opened.zoom === null) {
          opened.zoomBlock()
        } else {
          opened.zoom = null
        }
      },
      everywhere,
    ),
    inReport(
      "refresh",
      "run the queries of the report again",
      ["r"],
      { label: "refresh", when: hasBlocks },
      (opened) => refreshReport(app, opened),
      everywhere,
    ),
    close,
    scrollTo(
      "left",
      "scroll the table to the left",
      ["h", "left"],
      (table, count) => table.scrollColumns(-count),
      scroll,
    ),
    ...scrollActions({
      component: blockComponent,
      noun: "the table",
      current: scrolled,
      when: () => scrolled() !== null,
    }),
    scrollTo(
      "right",
      "scroll the table to the right",
      ["l", "right"],
      (table, count) => table.scrollColumns(count),
      scroll,
    ),
    scrollTo("first-column", "show the first column", ["0"], (table) => table.goToColumn(0)),
    scrollTo("last-column", "show the last column", ["$"], (table) =>
      table.goToColumn(Number.POSITIVE_INFINITY),
    ),
    inReport(
      "next-block",
      "show the next block",
      ["n"],
      others,
      (opened, { count }) => zoomBeside(opened, count),
      [blockComponent],
    ),
    inReport(
      "previous-block",
      "show the previous block",
      ["p"],
      others,
      (opened, { count }) => zoomBeside(opened, -count),
      [blockComponent],
    ),
    showBlocks,
  ]
}
