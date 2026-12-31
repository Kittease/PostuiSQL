// The search in the help: it leaves only the lines that match what is typed after `/`.
import { findMatch, type StyleInput } from "tui"
import { type Area, put } from "./draw.ts"
import { helpSearchComponent } from "./focus.ts"
import type { HelpEntry, HelpGroup } from "./help.ts"
import { endSearch, openSearch } from "./list.actions.ts"
import type { AppState, HelpState } from "./state.ts"

/** The words of a search, in lower case: `findMatch` then ignores the case. */
export function wordsOf(query: string): readonly string[] {
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== "")
}

function hasWord({ searched, names }: HelpEntry, word: string): boolean {
  // A key counts from its start: `gd` is not `PgDn`.
  return findMatch(searched, word) >= 0 || names.some((name) => name.startsWith(word))
}

/**
 * The entries that have every word, each in its keys, its description, its id or the title of its
 * group. A group without any is left out.
 */
export function matchingGroups(
  groups: readonly HelpGroup[],
  words: readonly string[],
): readonly HelpGroup[] {
  const found: HelpGroup[] = []
  for (const { title, entries } of groups) {
    // The words of the title are found for all of its entries.
    const left = words.filter((word) => findMatch(title, word) < 0)
    const matching = entries.filter((entry) => left.every((word) => hasWord(entry, word)))
    if (matching.length > 0) {
      found.push({ title, entries: matching })
    }
  }
  return found
}

/** Writes one line as `put` does, with each of the words highlighted. */
export function putFound(
  area: Area,
  column: number,
  row: number,
  value: string,
  words: readonly string[],
  style: StyleInput,
): void {
  const match = { fg: area.theme.onAccent, bg: area.theme.match }
  let at = column
  let from = 0
  while (from < value.length) {
    let start = value.length
    let end = value.length
    for (const word of words) {
      const found = findMatch(value, word, from)
      // The longest of the words that start at the same place.
      if (found >= 0 && (found < start || (found === start && found + word.length > end))) {
        start = found
        end = found + word.length
      }
    }
    at = put(area, at, row, value.slice(from, start), style)
    at = put(area, at, row, value.slice(start, end), match)
    from = end
  }
}

/** Changes what is searched. The whole list is shown again from where it was left. */
function setQuery(help: HelpState, query: string): void {
  if (help.query === "") {
    help.left = help.offset
  }
  help.query = query
  help.offset = query === "" ? help.left : 0
}

/** Shows the whole help again. */
export function clearHelpSearch({ help }: AppState): void {
  if (help !== null) {
    setQuery(help, "")
  }
}

/** Gives the keys to the search of the help, which goes on from what was typed before. */
export function searchHelp(state: AppState): void {
  const { help } = state
  if (help === null) {
    return
  }
  // Another search would stay open without its keys.
  endSearch(state)
  openSearch(state, {
    pattern: () => help.query,
    type: (query) => setQuery(help, query),
    accept: () => {
      if (help.query.trim() === "") {
        setQuery(help, "")
      }
      return null
    },
    cancel: () => setQuery(help, ""),
    component: helpSearchComponent,
  })
}
