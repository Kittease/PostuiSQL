// The keys of the history. Those that edit what is typed are the ones of every search.
import { type ListState, moveCursor, movePage } from "../components/list.ts"
import type { Action, Binding, Mode } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import {
  clearHistory,
  closeHistory,
  copyPicked,
  deletePicked,
  historyComponent,
  loadPicked,
} from "./history.ts"

const typing: readonly Mode[] = ["command"]

function inHistory(...keys: readonly string[]): Binding[] {
  return keys.map((sequence) => ({
    context: `component:${historyComponent}`,
    keys: sequence,
    modes: typing,
  }))
}

/** Moving in the history, and taking a statement from it. */
export function historyActions(app: App): readonly Action[] {
  const { state } = app
  const onList = (move: (list: ListState) => void) => {
    if (state.history.picker !== null) {
      move(state.history.picker.list)
    }
  }
  return [
    {
      id: "history.load",
      description: "put the statement in the SQL panel",
      hint: { label: "put in the SQL panel", short: "use" },
      bindings: inHistory("enter"),
      run: () => loadPicked(app),
    },
    {
      id: "history.down",
      description: "go to the statement below, run before",
      hint: { label: "move" },
      bindings: inHistory("down", "ctrl+n"),
      run: () => onList((list) => moveCursor(list, 1)),
    },
    {
      id: "history.up",
      description: "go to the statement above, run after",
      hint: { label: "move" },
      bindings: inHistory("up", "ctrl+p"),
      run: () => onList((list) => moveCursor(list, -1)),
    },
    {
      id: "history.page-down",
      description: "go half a page down in the history",
      bindings: inHistory("pagedown", "ctrl+d"),
      run: () => onList((list) => movePage(list, 1)),
    },
    {
      id: "history.page-up",
      description: "go half a page up in the history",
      bindings: inHistory("pageup"),
      run: () => onList((list) => movePage(list, -1)),
    },
    {
      id: "history.copy",
      description: "copy the statement",
      hint: { label: "copy" },
      bindings: inHistory("ctrl+y"),
      run: () => copyPicked(app),
    },
    {
      id: "history.delete",
      description: "delete the statement from the history",
      hint: { label: "delete", short: "drop" },
      bindings: inHistory("ctrl+x"),
      run: () => deletePicked(app),
    },
    {
      id: "history.clear",
      description: "delete the whole history of the profile",
      hint: { label: "delete all", short: "wipe" },
      bindings: inHistory("ctrl+l"),
      run: () => clearHistory(app),
    },
    {
      id: "history.close",
      description: "close the history",
      hint: { label: "close", pinned: true },
      bindings: inHistory("escape", "ctrl+c"),
      run: () => closeHistory(state),
    },
  ]
}
