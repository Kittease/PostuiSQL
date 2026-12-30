// An editor as the state of the app holds it: the text with its modes, what was last saved,
// and what drawing remembers.
import { TextBuffer } from "./buffer.ts"
import { Highlighter, type SyntaxHighlighter } from "./highlight.ts"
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
  readonly highlighter: SyntaxHighlighter
}

/** Creates an editor in normal mode at the start of `text`, which is SQL unless it is told otherwise. */
export function createEditor(
  text: string,
  options: VimOptions,
  highlighter: SyntaxHighlighter = new Highlighter(),
): EditorState {
  const buffer = new TextBuffer(text)
  return {
    vim: new Vim(buffer, undefined, options),
    options,
    saved: buffer.lines,
    scroll: { top: 0, left: 0 },
    highlighter,
  }
}

/** Whether the text differs from what was opened or last saved. Undoing every edit makes it equal. */
export function isModified({ vim, saved }: EditorState): boolean {
  return !isSameText(vim.buffer.lines, saved)
}

/** Whether two texts have the same lines. */
export function isSameText(lines: readonly string[], others: readonly string[]): boolean {
  return lines.length === others.length && lines.every((line, index) => line === others[index])
}

/** The lines of a text as an editor has them, whatever its line breaks. */
export function linesOf(text: string): readonly string[] {
  return new TextBuffer(text).lines
}

/** Remembers the text that was just saved. The editor may already hold another one. */
export function setSaved(editor: EditorState, text: string): void {
  editor.saved = linesOf(text)
}
