// The keys of every list: those that work on the list with the focus, and those that work while
// a search is typed after `/`, in a list or elsewhere.
import { features } from "../generated/features.ts"
import { notify } from "./actions.ts"
import { answerSelect, openedDialog } from "./components/dialog.ts"
import {
  acceptSearch,
  cancelSearch,
  currentItem,
  fold,
  goToEnd,
  goToItem,
  type ListItem,
  type ListState,
  moveCursor,
  movePage,
  searchAgain,
  startSearch,
  toggleFold,
  typePattern,
} from "./components/list.ts"
import { clustersOf } from "./editor/graphemes.ts"
import { featureInFront } from "./focus.ts"
import type { Action, Binding, Mode } from "./keymap/keymap.ts"
import type { App } from "./panel.ts"
import { panels } from "./panels/index.ts"
import type { AppState, TypedSearch } from "./state.ts"

export const order = 20

/** Finds the list with the focus, and what opens its items. */
export interface ListTarget {
  readonly list: () => ListState | null
  readonly open: (item: ListItem) => void
}

/** The binding of some keys in the lists. */
function inList(keys: string): Binding {
  return { context: "component:list", keys }
}

const typing: readonly Mode[] = ["command"]

/** The binding of some keys while a search is typed. */
function inSearch(keys: string): Binding {
  return { context: "component:search", keys, modes: typing }
}

/** Gives the keys to a search that has started. */
export function openSearch(state: AppState, search: TypedSearch): void {
  state.searching = search
}

/** Starts the search of a list. */
function searchList(state: AppState, list: ListState): void {
  startSearch(list)
  openSearch(state, {
    pattern: () => list.search.pattern,
    type: (pattern) => typePattern(list, pattern),
    accept: () => (acceptSearch(list) ? null : missMessage(list.search.pattern)),
    cancel: () => cancelSearch(list),
  })
}

/** Gives the keys back to what was searched. */
function closeSearch(state: AppState): void {
  state.searching = null
}

/** Ends the search being typed, if there is one, where it is: something else needs the keys. */
export function endSearch(state: AppState): void {
  if (state.searching !== null) {
    state.searching.accept()
    closeSearch(state)
  }
}

/** Adds typed or pasted text to the search. Does nothing when no search is being typed. */
export function typeSearch({ searching }: AppState, text: string): void {
  if (searching !== null) {
    searching.type(searching.pattern() + text.replace(/\s+/g, " "))
  }
}

function missMessage(pattern: string): string {
  return `Nothing in this list matches "${pattern}".`
}

/** The actions of the lists, on the list that `target` finds. */
export function actionsOnList(state: AppState, target: ListTarget): readonly Action[] {
  const onList = (change: (list: ListState) => void) => {
    const list = target.list()
    if (list !== null) {
      change(list)
    }
  }
  const openCurrent = (list: ListState) => {
    const item = currentItem(list)
    if (item !== undefined) {
      target.open(item)
    }
  }
  const nextMatch = (list: ListState, count: number) => {
    const { pattern } = list.search
    if (pattern === "") {
      notify(state, "There is no search to repeat. Search for something first.")
    } else if (!searchAgain(list, count)) {
      notify(state, missMessage(pattern), "warning")
    }
  }
  const erase = (shorten: (pattern: string) => string) => {
    if (state.searching !== null) {
      state.searching.type(shorten(state.searching.pattern()))
    }
  }
  const cancel = () => {
    state.searching?.cancel()
    closeSearch(state)
  }
  return [
    {
      id: "list.open",
      description: "open the item, or fold and unfold a branch",
      hint: { label: "open" },
      bindings: [inList("enter")],
      run: () =>
        onList((list) => {
          if (currentItem(list)?.kind === "branch") {
            toggleFold(list)
          } else {
            openCurrent(list)
          }
        }),
    },
    {
      id: "list.unfold",
      description: "unfold the branch, or open the item",
      bindings: [inList("l"), inList("right")],
      run: () =>
        onList((list) => {
          const item = currentItem(list)
          if (item?.kind !== "branch") {
            openCurrent(list)
          } else if (list.folded.has(item.id)) {
            toggleFold(list)
          }
        }),
    },
    {
      id: "list.fold",
      description: "fold the branch",
      bindings: [inList("h"), inList("left")],
      run: () => onList(fold),
    },
    {
      id: "list.down",
      description: "go down in the list",
      bindings: [inList("j"), inList("down")],
      run: ({ count }) => onList((list) => moveCursor(list, count)),
    },
    {
      id: "list.up",
      description: "go up in the list",
      bindings: [inList("k"), inList("up")],
      run: ({ count }) => onList((list) => moveCursor(list, -count)),
    },
    {
      id: "list.half-page-down",
      description: "go half a page down in the list",
      bindings: [inList("ctrl+d"), inList("pagedown")],
      run: ({ count }) => onList((list) => movePage(list, count)),
    },
    {
      id: "list.half-page-up",
      description: "go half a page up in the list",
      bindings: [inList("ctrl+u"), inList("pageup")],
      run: ({ count }) => onList((list) => movePage(list, -count)),
    },
    {
      id: "list.top",
      description: "go to the first item, or to a numbered one",
      bindings: [inList("gg")],
      run: ({ count }) => onList((list) => goToItem(list, count)),
    },
    {
      id: "list.bottom",
      description: "go to the last item, or to a numbered one",
      bindings: [inList("G")],
      run: ({ count, counted }) =>
        onList((list) => (counted ? goToItem(list, count) : goToEnd(list))),
    },
    {
      id: "list.search",
      description: "search the list",
      hint: { label: "search" },
      bindings: [inList("/")],
      run: () => onList((list) => searchList(state, list)),
    },
    {
      id: "list.next-match",
      description: "go to the next match",
      bindings: [inList("n")],
      // A panel can have a use for this key, such as adding an item.
      yields: () => (target.list()?.search.pattern ?? "") === "",
      run: ({ count }) => onList((list) => nextMatch(list, count)),
    },
    {
      id: "list.previous-match",
      description: "go to the previous match",
      bindings: [inList("N")],
      yields: () => (target.list()?.search.pattern ?? "") === "",
      run: ({ count }) => onList((list) => nextMatch(list, -count)),
    },
    {
      id: "search.accept",
      description: "stay on the match",
      hint: { label: "stay on the match" },
      bindings: [inSearch("enter")],
      run: () => {
        const missed = state.searching?.accept() ?? null
        if (missed !== null) {
          notify(state, missed, "warning")
        }
        closeSearch(state)
      },
    },
    {
      id: "search.cancel",
      description: "go back to where the search started",
      hint: { label: "cancel" },
      bindings: [inSearch("escape"), inSearch("ctrl+c")],
      run: cancel,
    },
    {
      id: "search.erase",
      description: "erase a character, or leave when empty",
      bindings: [inSearch("backspace")],
      run: () => {
        if (state.searching?.pattern() === "") {
          cancel()
        } else {
          erase((pattern) => clustersOf(pattern).slice(0, -1).join(""))
        }
      },
    },
    {
      id: "search.erase-word",
      description: "erase a word",
      bindings: [inSearch("ctrl+w")],
      run: () => erase((pattern) => pattern.replace(/\S+\s*$/, "")),
    },
    {
      id: "search.erase-all",
      description: "erase the whole search",
      bindings: [inSearch("ctrl+u")],
      run: () => erase(() => ""),
    },
  ]
}

/**
 * The actions of the lists, on the one of the dialog that is open, or else of the feature that has the
 * keys, or else of the focused panel.
 */
export function listActions(app: App): readonly Action[] {
  const { state } = app
  const focused = () =>
    featureInFront(state, features) ?? panels.find((panel) => panel.id === state.focus)
  return actionsOnList(state, {
    list: () => {
      const dialog = openedDialog(state)
      return dialog?.kind === "select" ? dialog.list : (focused()?.list?.(state) ?? null)
    },
    open: (item) => {
      if (openedDialog(state) === null) {
        focused()?.openItem?.(app, item)
      } else {
        answerSelect(state, item.id)
      }
    },
  })
}
