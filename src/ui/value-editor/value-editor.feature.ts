import type { Key } from "tui"
import { notify } from "../actions.ts"
import { keysWhilePlaying, playOn, stopPlaying } from "../editor/play.ts"
import type { Focus } from "../keymap/keymap.ts"
import type { App, Feature, PanelInput } from "../panel.ts"
import { drawValueEditor } from "./draw.ts"
import { valueEditorComponent } from "./value-editor.ts"

const focus: Focus = { component: valueEditorComponent, modal: true }

function handle(app: App, key: Key): readonly Key[] {
  const { state } = app
  const { valueEditor } = state
  if (valueEditor === null) {
    return [key]
  }
  const { vim } = valueEditor.editor
  if (vim.playing !== undefined) {
    return keysWhilePlaying(app, vim, key, "value.cancel", focus)
  }
  const result = valueEditor.handle(key)
  if (result.type === "unhandled") {
    return result.keys
  }
  if (vim.message !== undefined) {
    notify(state, vim.message, "warning")
  }
  // The mode on the screen is read in the editor itself.
  playOn(
    app,
    () => vim,
    () => {},
  )
  return []
}

const input: PanelInput = {
  handle,
  pending: ({ valueEditor }) => valueEditor?.editor.vim.pending ?? "",
  prompt: ({ valueEditor }) => {
    const prompt = valueEditor?.editor.vim.prompt
    return prompt === undefined ? null : `/${prompt}`
  },
}

/** The value edited over the panels, with the keys of the SQL editor. The panels get no key. */
export const valueEditorFeature: Feature = {
  draw: (screen, { state }) => {
    if (state.valueEditor !== null) {
      drawValueEditor(screen, state, state.valueEditor)
    }
  },
  focus: ({ valueEditor }) => (valueEditor === null ? null : focus),
  mode: ({ valueEditor }) => valueEditor?.editor.vim.mode ?? null,
  input,
  close: ({ state: { valueEditor } }) => {
    if (valueEditor !== null) {
      stopPlaying(valueEditor.editor.vim)
    }
  },
}
