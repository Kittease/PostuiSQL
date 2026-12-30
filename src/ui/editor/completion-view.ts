// Draws the suggestions in a box next to the cursor of the editor.
import { type Color, widthOf } from "tui"
import { visible } from "../../core/index.ts"
import type { Suggestion, SuggestionKind } from "../../sql/complete.ts"
import { drawSuggestionList, type SuggestionLine } from "../components/suggestion-list.ts"
import type { Area } from "../draw.ts"
import { overlayTheme, type Theme } from "../theme.ts"
import type { CompletionPopup } from "./completion.state.ts"

/** The two bars at the bottom of the screen. */
const barRows = 2

/** The letter that tells what a suggestion is, so that it does not rely on colours. */
const markers: Readonly<Record<SuggestionKind, string>> = {
  relation: "T",
  column: "C",
  schema: "S",
  function: "F",
  keyword: "K",
}

function markerColor(theme: Theme, kind: SuggestionKind): Color {
  switch (kind) {
    case "relation":
    case "schema":
      return theme.focus
    case "column":
      return theme.syntax.string
    case "function":
      return theme.syntax.function
    case "keyword":
      return theme.syntax.keyword
  }
}

/** Describes a suggestion. A name from a database can hold any character. */
function lineOf(suggestion: Suggestion | undefined, theme: Theme): SuggestionLine {
  if (suggestion === undefined) {
    return { label: "", detail: "", marker: null, special: false }
  }
  const { kind, label, detail } = suggestion
  return {
    label: visible(label),
    // The type of a column, what a relation is...
    detail: kind === "keyword" ? "keyword" : visible(detail),
    marker: { letter: markers[kind], color: markerColor(theme, kind) },
    special: false,
  }
}

/**
 * Draws the list at the cursor of the frame, which the editor has just placed, with the names below
 * what is typed. Draws nothing when the cursor is not shown.
 */
export function drawCompletion({ frame, theme, rect }: Area, popup: CompletionPopup): void {
  const { cursor } = frame
  const { suggestions, highlighted, typed } = popup
  if (cursor === null) {
    return
  }
  const colors = overlayTheme(theme)
  const { x, y, columns, rows } = rect
  drawSuggestionList(
    { frame, theme, rect: { x, y, columns, rows: Math.max(0, rows - barRows) } },
    {
      count: suggestions.length,
      lineAt: (index) => lineOf(suggestions[index], colors),
      highlighted,
      total: String(suggestions.length),
      x: cursor.x - widthOf(typed),
      line: cursor.y,
    },
  )
}
