// The names of the open buffers, in the strip of the SQL panel and in the list of `:ls`.
import { truncate } from "tui"
import { isModified } from "../editor/editor.ts"
import { excerptOf } from "../run/report.ts"
import type { AppState } from "../state.ts"
import { contentOf, nameOf, shortNameOf } from "./buffers.ts"

/** Follows the name of what differs from what was opened or saved. */
export const modifiedMark = " [+]"

/** The columns a name can take in the strip, so that several fit. */
const titleWidth = 24

/**
 * The titles of the buffers in the strip, in its order. Tables with the same name are told apart by
 * their schema.
 */
export function bufferTitles(state: AppState): readonly string[] {
  const contents = state.buffers.list.map((buffer) => contentOf(state, buffer))
  const names = contents.map(({ open }) => shortNameOf(open))
  return contents.map(({ open, editor }) => {
    const short = shortNameOf(open)
    const isAlone = names.filter((name) => name === short).length === 1
    const name = truncate(isAlone ? short : nameOf(open), titleWidth)
    return `${name}${isModified(editor) ? modifiedMark : ""}`
  })
}

/** How `:ls` lists the buffers, in the order of the strip: the full name, then the start of the SQL. */
export function bufferLabels(state: AppState): readonly string[] {
  return state.buffers.list.map((buffer) => {
    const { open, editor } = contentOf(state, buffer)
    const scope = open?.kind === "snippet" ? ` (${open.scope})` : ""
    const sql = excerptOf(editor.vim.buffer.text.trim())
    const name = `${nameOf(open)}${scope}${isModified(editor) ? modifiedMark : ""}`
    return sql === "" ? name : `${name} · ${sql}`
  })
}
