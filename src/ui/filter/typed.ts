// Tells what the user typed from what the keys of the grid wrote.
import type { Dialect } from "../../core/index.ts"
import { splitStatements } from "../../sql/statements.ts"
import { type EditorState, isModified } from "../editor/editor.ts"
import type { FilterState } from "./filter.state.ts"

/**
 * Whether the user typed in the SQL panel, or in the text of another buffer. The filters and the
 * sort that the keys of the grid and `:where` added to its statements do not count.
 */
export function wasTyped(editor: EditorState, filter: FilterState, dialect: Dialect): boolean {
  if (!isModified(editor)) {
    return false
  }
  const { text } = editor.vim.buffer
  let before = ""
  let from = 0
  for (const statement of splitStatements(text, dialect)) {
    before += text.slice(from, statement.start)
    before += filter.originals.get(statement.text) ?? statement.text
    from = statement.end
  }
  return before + text.slice(from) !== editor.saved.join("\n")
}
