import type { Key } from "tui"
import { visible } from "../../core/index.ts"
import { notify } from "../actions.ts"
import { followEditorKey, takeCompletionKey } from "../editor/completion.ts"
import { isModified } from "../editor/editor.ts"
import { editorMouse } from "../editor/mouse.ts"
import { drawEditor } from "../editor/view.ts"
import type { App, Panel, PanelArea, PanelInput } from "../panel.ts"
import type { AppState, OpenObject } from "../state.ts"

export const place = "main"
export const order = 10

function nameOf(open: OpenObject): string {
  return open.kind === "table"
    ? open.relation.name
    : open.kind === "query"
      ? open.title
      : visible(open.name)
}

function title({ open, editor }: AppState): string {
  const name = open === null ? "" : ` · ${nameOf(open)}`
  return `SQL${name}${isModified(editor) ? " [+]" : ""}`
}

function handle(app: App, key: Key): readonly Key[] {
  const { state } = app
  const { vim } = state.editor
  if (takeCompletionKey(app, key)) {
    return []
  }
  const inserting = vim.mode === "insert"
  const result = vim.handle(key)
  state.mode = vim.mode
  followEditorKey(app, key, inserting && result.type === "handled")
  if (result.type === "unhandled") {
    return result.keys
  }
  if (vim.message !== undefined) {
    notify(state, vim.message, "warning")
  }
  return []
}

const input: PanelInput = {
  handle,
  pending: ({ editor }) => editor.vim.pending,
  prompt: ({ editor }) => {
    const { prompt } = editor.vim
    return prompt === undefined ? null : `/${prompt}`
  },
}

function draw({ frame, theme, rect, state, focused }: PanelArea): void {
  drawEditor({ frame, theme, rect }, state.editor, focused)
}

/** Panel 5: the statement that produced the rows of the results panel. */
export const sqlPanel: Panel = {
  id: "sql",
  name: "SQL",
  title,
  component: () => "editor",
  mouse: () => editorMouse,
  input,
  contentRows: ({ editor }) => editor.vim.buffer.lines.length,
  draw,
}
