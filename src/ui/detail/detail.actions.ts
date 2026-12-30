// The key that opens the whole value of a cell, and those that work while it is open.
import { visible } from "../../core/index.ts"
import { notify } from "../actions.ts"
import { gridComponent } from "../grid/grid.actions.ts"
import type { Action, Binding, Hint } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { Detail, detailComponent } from "./detail.ts"
import { scrollActions } from "./scroll-keys.ts"

/** Opens the value under the cursor of the grid. */
function openDetail({ state }: App): void {
  const { grid } = state
  const column = grid?.columns[grid.column]
  if (grid === null || column === undefined) {
    return
  }
  const { newRow } = grid
  if (newRow !== null) {
    const to = newRow.overlay.get(grid.column) ?? { kind: "default" }
    if (to.kind === "default") {
      notify(state, "The server gives this value once the row is applied.")
    } else {
      state.detail = new Detail(column, to.value)
    }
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
    run: (detail: Detail) => void,
    hint: Hint,
  ): Action {
    return {
      id: `detail.${name}`,
      description,
      hint,
      bindings: keys.map(
        (one): Binding => ({ context: `component:${detailComponent}`, keys: one }),
      ),
      run: () => {
        if (state.detail !== null) {
          run(state.detail)
        }
      },
    }
  }
  return [
    {
      id: "grid.detail",
      description: "show the whole value of the cell",
      hint: { label: "whole value" },
      bindings: [{ context: `component:${gridComponent}`, keys: "K" }],
      run: () => openDetail(app),
    },
    ...scrollActions({
      component: detailComponent,
      noun: "the value",
      current: () => state.detail,
    }),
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
