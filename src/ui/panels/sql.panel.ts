import type { Key } from "tui"
import { notify } from "../actions.ts"
import { shortNameOf, showBuffer } from "../buffers/buffers.ts"
import { bufferTitles, modifiedMark } from "../buffers/titles.ts"
import { cancelAction } from "../busy.ts"
import { followEditorKey, takeCompletionKey } from "../editor/completion.ts"
import { isModified } from "../editor/editor.ts"
import { editorMouse } from "../editor/mouse.ts"
import { keysWhilePlaying, playOn, recordingText, stopPlaying } from "../editor/play.ts"
import { drawEditor } from "../editor/view.ts"
import type { App, Panel, PanelArea, PanelInput, TabStrip } from "../panel.ts"
import type { AppState } from "../state.ts"

export const place = "main"
export const order = 10

function title({ open, editor }: AppState): string {
  const name = open === null ? "" : ` · ${shortNameOf(open)}`
  return `SQL${name}${isModified(editor) ? modifiedMark : ""}`
}

/** The open buffers, once there are several. */
function tabs(state: AppState): TabStrip | null {
  const { list, active } = state.buffers
  return list.length === 1
    ? null
    : {
        label: "SQL",
        titles: bufferTitles(state),
        active: list.findIndex(({ id }) => id === active),
      }
}

function handle(app: App, key: Key): readonly Key[] {
  const { state } = app
  const { vim } = state.editor
  if (vim.playing !== undefined) {
    return keysWhilePlaying(app, vim, key, cancelAction, { panel: "sql", component: "editor" })
  }
  if (takeCompletionKey(app, key)) {
    return []
  }
  // The `a` of `Ctrl+r a` is no letter of a name to complete.
  const inserting = vim.mode === "insert" && vim.pending === ""
  const result = vim.handle(key)
  // A capital mark may have shown another buffer.
  const current = () => state.editor.vim
  const { mode, message } = current()
  state.mode = mode
  followEditorKey(app, key, inserting && result.type === "handled")
  if (result.type === "unhandled") {
    return result.keys
  }
  if (message !== undefined) {
    notify(state, message, "warning")
  }
  playOn(app, current, () => {
    if (state.focus === "sql") {
      state.mode = current().mode
    }
  })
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
  names: "title",
  title,
  tabs,
  footer: ({ editor }) => recordingText(editor.vim),
  openTab: (state, index) => {
    const buffer = state.buffers.list.at(index)
    if (buffer !== undefined) {
      showBuffer(state, buffer.id)
    }
  },
  component: () => "editor",
  mouse: () => editorMouse,
  input,
  contentRows: ({ editor }) => editor.vim.buffer.lines.length,
  close: ({ state }) => stopPlaying(state.editor.vim),
  draw,
}
