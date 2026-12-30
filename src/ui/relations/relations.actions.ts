// The keys of the diagram in the Relations tab.
import type { Direction } from "../actions.ts"
import type { Action, Hint, Invocation } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { cycleTab } from "../shell.actions.ts"
import {
  centerFocused,
  changeDepth,
  moveFocus,
  openFocused,
  relationsComponent,
} from "./relations.ts"

/** The actions of the Relations tab, while it shows a diagram. */
export function relationsActions(app: App): readonly Action[] {
  const { state } = app
  function inDiagram(
    name: string,
    description: string,
    keys: readonly string[],
    run: (invocation: Invocation) => void,
    hint?: Hint,
  ): Action {
    const action: Action = {
      id: `relations.${name}`,
      description,
      bindings: keys.map((one) => ({ context: `component:${relationsComponent}`, keys: one })),
      run,
    }
    if (hint !== undefined) {
      action.hint = hint
    }
    return action
  }
  const move = (name: string, where: string, direction: Direction, arrow: string) =>
    inDiagram(name, `go to the table ${where}`, [direction, arrow], ({ count }) =>
      moveFocus(state, direction, count),
    )
  const depth: Hint = { label: "depth" }
  const tabs: Hint = { label: "tabs" }
  return [
    move("left", "on the left", "h", "left"),
    move("down", "below", "j", "down"),
    move("up", "above", "k", "up"),
    move("right", "on the right", "l", "right"),
    inDiagram("center", "put the table in the centre", ["enter"], () => centerFocused(state), {
      label: "centre",
    }),
    inDiagram("open", "open the table", ["gd"], () => openFocused(app), { label: "open" }),
    inDiagram(
      "deeper",
      "show tables one foreign key further",
      ["]d"],
      ({ count }) => changeDepth(state, count),
      depth,
    ),
    inDiagram(
      "shallower",
      "leave out the farthest tables",
      ["[d"],
      ({ count }) => changeDepth(state, -count),
      depth,
    ),
    // `]` alone starts `]d` here, so the keys of the tabs are doubled.
    inDiagram(
      "previous-tab",
      "leave the diagram for the previous tab",
      ["[["],
      ({ count }) => cycleTab(state, -count),
      tabs,
    ),
    inDiagram(
      "next-tab",
      "leave the diagram for the next tab",
      ["]]"],
      ({ count }) => cycleTab(state, count),
      tabs,
    ),
  ]
}
