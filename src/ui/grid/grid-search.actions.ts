// The keys of the search in the rows in memory. Those that work while its text is typed are the
// ones of every search, in `list.actions.ts`.
import { dismissNotification, notify } from "../actions.ts"
import type { Action, Mode } from "../keymap/keymap.ts"
import { openSearch } from "../list.actions.ts"
import type { App } from "../panel.ts"
import { inGrid } from "./grid.actions.ts"
import type { Grid } from "./grid.ts"

/** After the moves of the grid. */
export const order = 45

/** A search moves the cursor, so it also extends the range of rows being selected. */
const moving: readonly Mode[] = ["normal", "visual"]

/** Says that nothing matches, and why a value the table has may be missing. */
function missMessage({ search, loadedCount, rowCount, hiddenCount }: Grid): string {
  const { pattern } = search
  const hidden = hiddenCount === 0 ? "" : " Hidden columns are not searched."
  return loadedCount === rowCount
    ? `No row matches "${pattern}".${hidden}`
    : `No loaded row matches "${pattern}". Scroll to load others.${hidden}`
}

/** The actions that find a text in the loaded rows of the Results tab. */
export function gridSearchActions(app: App): readonly Action[] {
  const { state } = app
  const isErrorShown = () => state.notifications.at(0)?.level === "error"
  const again = (count: number) => {
    const { grid } = state
    if (grid === null) {
      return
    }
    if (grid.search.pattern === "") {
      notify(state, "There is no search to repeat. Search for something first.")
    } else if (!grid.searchAgain(count)) {
      notify(state, missMessage(grid), "warning")
    }
  }
  return [
    {
      id: "grid.search",
      description: "find text in the loaded rows",
      hint: { label: "find" },
      bindings: [inGrid("/", moving)],
      run: () => {
        const { grid } = state
        if (grid === null) {
          return
        }
        grid.startSearch()
        openSearch(state, {
          pattern: () => grid.search.pattern,
          type: (pattern) => grid.typeSearch(pattern),
          accept: () => (grid.acceptSearch() ? null : missMessage(grid)),
          cancel: () => grid.cancelSearch(),
        })
      },
    },
    {
      id: "grid.next-match",
      description: "go to the next cell that matches",
      bindings: [inGrid("n", moving)],
      run: ({ count }) => again(count),
    },
    {
      id: "grid.previous-match",
      description: "go to the previous cell that matches",
      bindings: [inGrid("N", moving)],
      run: ({ count }) => again(-count),
    },
    {
      id: "grid.clear-search",
      description: "clear highlights, selection or message",
      // These keys hide those that dismiss a message elsewhere, so they do it too.
      hint: {
        label: "dismiss",
        pinned: true,
        when: () => (state.grid?.search.pattern ?? "") === "" && isErrorShown(),
      },
      bindings: [inGrid("escape", ["normal"])],
      // An error goes before the selection: what failed can be tried again on the same rows. The
      // other messages leave by themselves, so they go last.
      run: () => {
        const { grid } = state
        if (grid !== null && grid.search.pattern !== "") {
          grid.clearSearch()
        } else if (grid === null || isErrorShown() || grid.selectedCount === 0) {
          dismissNotification(state)
        } else {
          grid.clearSelection()
        }
      },
    },
  ]
}
