// The key that opens the filter builder, and those that work while it is open.
import { goToEnd, goToItem, moveCursor } from "../components/list.ts"
import { inGrid } from "../grid/grid.actions.ts"
import type { Action, Binding, Hint, Invocation } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import {
  addToBuilder,
  applyBuilder,
  askInBuilder,
  builderComponent,
  changeColumnInBuilder,
  editInBuilder,
  type FilterBuilder,
  openBuilder,
  removeFromBuilder,
} from "./builder.ts"

/** After the keys that filter by a value and sort. */
export const order = 49

/** The actions of the filter builder. */
export function filterBuilderActions(app: App): readonly Action[] {
  const { state } = app
  const inBuilder = (...keys: readonly string[]): Binding[] =>
    keys.map((sequence) => ({ context: `component:${builderComponent}`, keys: sequence }))
  const withBuilder =
    (run: (builder: FilterBuilder, invocation: Invocation) => void) => (invocation: Invocation) => {
      if (state.filterBuilder !== null && !state.filterBuilder.asking) {
        run(state.filterBuilder, invocation)
      }
    }
  const onEntry = (label: string): Hint => ({
    label,
    when: () => (state.filterBuilder?.entries.length ?? 0) > 0,
  })
  return [
    {
      id: "grid.build-filter",
      description: "open the filter builder",
      bindings: [inGrid("F", ["normal"])],
      run: () => openBuilder(app),
    },
    {
      id: "filter-builder.add",
      description: "add a condition",
      hint: { label: "add" },
      bindings: inBuilder("a"),
      run: withBuilder((builder) => askInBuilder(app, builder, addToBuilder)),
    },
    {
      id: "filter-builder.edit",
      description: "edit the operator and the value",
      hint: onEntry("edit"),
      bindings: inBuilder("e"),
      run: withBuilder((builder) => askInBuilder(app, builder, editInBuilder)),
    },
    {
      id: "filter-builder.column",
      description: "change the column of the condition",
      hint: onEntry("column"),
      bindings: inBuilder("c"),
      run: withBuilder((builder) => askInBuilder(app, builder, changeColumnInBuilder)),
    },
    {
      id: "filter-builder.remove",
      description: "remove the condition",
      hint: onEntry("remove"),
      bindings: inBuilder("dd"),
      run: withBuilder((builder, { count }) => removeFromBuilder(builder, count)),
    },
    {
      id: "filter-builder.down",
      description: "go to the condition below",
      bindings: inBuilder("j", "down"),
      run: withBuilder(({ list }, { count }) => moveCursor(list, count)),
    },
    {
      id: "filter-builder.up",
      description: "go to the condition above",
      bindings: inBuilder("k", "up"),
      run: withBuilder(({ list }, { count }) => moveCursor(list, -count)),
    },
    {
      id: "filter-builder.top",
      description: "go to the first condition",
      bindings: inBuilder("gg"),
      run: withBuilder(({ list }, { count }) => goToItem(list, count)),
    },
    {
      id: "filter-builder.bottom",
      description: "go to the last condition",
      bindings: inBuilder("G"),
      run: withBuilder(({ list }, { count, counted }) =>
        counted ? goToItem(list, count) : goToEnd(list),
      ),
    },
    {
      id: "filter-builder.apply",
      description: "filter the rows by these conditions",
      hint: { label: "apply", pinned: true },
      bindings: inBuilder("enter"),
      run: withBuilder((builder) => applyBuilder(app, builder)),
    },
    {
      id: "filter-builder.close",
      description: "close the builder and change nothing",
      hint: { label: "cancel", pinned: true },
      bindings: inBuilder("escape", "q", "ctrl+c"),
      run: withBuilder(() => {
        state.filterBuilder = null
      }),
    },
  ]
}
