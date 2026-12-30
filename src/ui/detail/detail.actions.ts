// The key that opens the whole value of a cell, and those that work while it is open.
import { visible } from "../../core/index.ts"
import { notify } from "../actions.ts"
import { gridComponent } from "../grid/grid.actions.ts"
import type { Action, Binding, Hint, Invocation } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { Detail, detailComponent } from "./detail.ts"

/** Opens the value under the cursor of the grid. */
function openDetail({ state }: App): void {
  const { grid } = state
  const column = grid?.columns[grid.column]
  if (grid === null || column === undefined) {
    return
  }
  const row = grid.rowAt(grid.row)
  if (row !== undefined) {
    state.detail = new Detail(column, row[grid.column] ?? null)
  } else if (grid.rowCount === 0) {
    notify(state, "There is no value to show: the result has no rows.")
  } else {
    notify(state, "This row is not loaded yet. Try again in a moment.")
  }
}

/** Copies the value as the server sent it, not as it is laid out. */
function copyValue(app: App, { value }: Detail): void {
  const { state, services } = app
  if (value === null) {
    notify(state, "NULL has no text to copy.", "warning")
    return
  }
  app.run(async () => {
    try {
      await services.clipboard.write(value)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(`The value was not copied. The system clipboard failed: ${visible(reason)}`)
    }
    notify(state, "Copied the whole value.", "success")
  })
}

/** The actions of the whole value of a cell. */
export function detailActions(app: App): readonly Action[] {
  const { state } = app
  function inDetail(
    name: string,
    description: string,
    keys: readonly string[],
    run: (detail: Detail, invocation: Invocation) => void,
    hint?: Hint,
  ): Action {
    const action: Action = {
      id: `detail.${name}`,
      description,
      bindings: keys.map(
        (one): Binding => ({ context: `component:${detailComponent}`, keys: one }),
      ),
      run: (invocation) => {
        if (state.detail !== null) {
          run(state.detail, invocation)
        }
      },
    }
    if (hint !== undefined) {
      action.hint = hint
    }
    return action
  }
  const scroll: Hint = { label: "scroll" }
  return [
    {
      id: "grid.detail",
      description: "show the whole value of the cell",
      hint: { label: "whole value" },
      bindings: [{ context: `component:${gridComponent}`, keys: "K" }],
      run: () => openDetail(app),
    },
    inDetail(
      "down",
      "scroll the value down",
      ["j", "down"],
      (detail, { count }) => detail.scroll(count),
      scroll,
    ),
    inDetail(
      "up",
      "scroll the value up",
      ["k", "up"],
      (detail, { count }) => detail.scroll(-count),
      scroll,
    ),
    inDetail("half-page-down", "scroll the value half a page down", ["ctrl+d"], (detail, on) =>
      detail.scrollPages(on.count / 2),
    ),
    inDetail("half-page-up", "scroll the value half a page up", ["ctrl+u"], (detail, on) =>
      detail.scrollPages(-on.count / 2),
    ),
    inDetail("page-down", "scroll the value a page down", ["ctrl+f", "pagedown"], (detail, on) =>
      detail.scrollPages(on.count),
    ),
    inDetail("page-up", "scroll the value a page up", ["ctrl+b", "pageup"], (detail, on) =>
      detail.scrollPages(-on.count),
    ),
    inDetail(
      "start",
      "show the start, or the row of the count",
      ["gg", "home"],
      (detail, { count }) => detail.goTo(count - 1),
    ),
    inDetail(
      "end",
      "show the end, or the row of the count",
      ["G", "end"],
      (detail, { count, counted }) => detail.goTo(counted ? count - 1 : Number.POSITIVE_INFINITY),
    ),
    inDetail("copy", "copy the value as it is stored", ["y"], (detail) => copyValue(app, detail), {
      label: "copy",
    }),
    inDetail(
      "close",
      "close the value",
      ["escape", "q", "K"],
      () => {
        state.detail = null
      },
      { label: "close", pinned: true },
    ),
  ]
}
