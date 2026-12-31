// The focus moved by the tree of a layout: the built-in one, one with hidden panels, and one with
// rows in columns.
import type { PanelLayout } from "../../../src/core/index.ts"
import { cyclePanel, focusPanel, movePanel } from "../../../src/ui/actions.ts"
import { createState } from "../../../src/ui/state.ts"
import { column, layoutA, layoutB, layoutC, row } from "../../helpers/layouts.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "A l:results k:sql h:schema j:changes l:sql h:changes j:queries 9k:profiles tab:schema 2 back:results",
  "B l:results k:results h:schema j:sql l:results h:sql j:sql 9k:schema tab:sql 2 back:results",
  "C l:sql k:results h:results j:sql l:sql h:schema j:changes 9k:results tab:profiles 2 back:sql",
  "nested l:sql k:sql h:schema j:changes l:sql h:changes j:changes 9k:schema tab:changes 2 back:profiles",
]

export async function run(): Promise<void> {
  const show = (name: string, layout: PanelLayout) => {
    const state = createState()
    focusPanel(state, "schema")
    const visited: string[] = []
    for (const direction of ["l", "k", "h", "j", "l", "h", "j"] as const) {
      movePanel(state, layout, direction)
      visited.push(`${direction}:${state.focus}`)
    }
    movePanel(state, layout, "k", 9)
    visited.push(`9k:${state.focus}`)
    cyclePanel(state, layout, 1)
    visited.push(`tab:${state.focus}`)
    cyclePanel(state, layout, -2)
    visited.push(`2 back:${state.focus}`)
    console.log(name, visited.join(" "))
  }
  show("A", layoutA)
  show("B", layoutB)
  show("C", layoutC)
  show("nested", row(column(row(1, 2), 3), 5, column(4, 6)))
}
