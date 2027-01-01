// An editor as the state of the app holds it: the text with its modes, what was last saved,
// and what drawing remembers.
import { TextBuffer } from "./buffer.ts"
import type { SyntaxHighlighter } from "./highlight.ts"
import { Vim, type VimOptions } from "./vim.ts"

/** The first line and the first terminal cell in view. */
export interface EditorScroll {
  top: number
  left: number
}

/** An editor. Its text is in `vim.buffer`. */
export interface EditorState {
  readonly vim: Vim
  /** What `vim` was made with, to make the next editor alike. */
  readonly options: VimOptions
  /** The lines as they were opened or last saved. */
  saved: readonly string[]
  /** Moved by drawing, which is what knows the size of the view, to keep the cursor in it. */
  readonly scroll: EditorScroll
  /** How many lines the view has room for, as it was last drawn. */
  rows: number
  readonly highlighter: SyntaxHighlighter
}

/**
 * Creates an editor in normal mode at the start of `text`.
 *
 * @param highlighter that of the language of the text: a `Highlighter` for SQL.
 */
export function createEditor(
  text: string,
  options: VimOptions,
  highlighter: SyntaxHighlighter,
): EditorState {
  const buffer = new TextBuffer(text)
  const editor: EditorState = {
    vim: new Vim(buffer, undefined, {
      ...options,
      tokens: () => highlighter.tokens?.(buffer.lines) ?? null,
      quotesWithBackticks: () => highlighter.quotesWithBackticks?.() ?? false,
      scroll: (distance) => scrollEditor(editor, distance, editor.rows),
    }),
    options,
    saved: buffer.lines,
    scroll: { top: 0, left: 0 },
    rows: 0,
    highlighter,
  }
  return editor
}

/**
 * Moves the lines in view by `distance`, up when it is negative, not past the ends. The cursor only
 * moves to stay among the `rows` lines in view.
 */
export function scrollEditor({ vim, scroll }: EditorState, distance: number, rows: number): void {
  const { lines, cursor } = vim.buffer
  const lowest = Math.max(0, lines.length - rows)
  const top = Math.max(0, Math.min(scroll.top + distance, lowest))
  scroll.top = top
  vim.goToLine(Math.max(top, Math.min(cursor.line, top + Math.max(1, rows) - 1)))
}

/** Whether the text differs from what was opened or last saved. Undoing every edit makes it equal. */
export function isModified({ vim, saved }: EditorState): boolean {
  return !isSameText(vim.buffer.lines, saved)
}

/** Whether two texts have the same lines. */
export function isSameText(lines: readonly string[], others: readonly string[]): boolean {
  return lines.length === others.length && lines.every((line, index) => line === others[index])
}

/**
 * Whether two texts are the same once they are in a file, which does not keep the empty lines at
 * the end.
 */
export function isSameFile(lines: readonly string[], others: readonly string[]): boolean {
  const length = lengthInFile(lines)
  return (
    length === lengthInFile(others) &&
    lines.every((line, index) => index >= length || line === others[index])
  )
}

function lengthInFile(lines: readonly string[]): number {
  return lines.findLastIndex((line) => line !== "") + 1
}

/** The lines of a text as an editor has them, whatever its line breaks. */
export function linesOf(text: string): readonly string[] {
  return new TextBuffer(text).lines
}

/** Remembers the text that was just saved. The editor may already hold another one. */
export function setSaved(editor: EditorState, text: string): void {
  const { lines } = editor.vim.buffer
  const saved = linesOf(text)
  // Empty lines at the end are not a change, as they are not in the file.
  editor.saved = isSameFile(saved, lines) ? lines : saved
}
