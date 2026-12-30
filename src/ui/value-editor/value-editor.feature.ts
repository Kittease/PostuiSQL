import type { Key } from "tui"
import { notify } from "../actions.ts"
import type { App, Feature, PanelInput } from "../panel.ts"
import { drawValueEditor } from "./draw.ts"
import { valueEditorComponent } from "./value-editor.ts"

function handle({ state }: App, key: Key): readonly Key[] {
  const { valueEditor } = state
  if (valueEditor === null) {
    return [key]
  }
  const result = valueEditor.handle(key)
  if (result.type === "unhandled") {
    return result.keys
  }
  const { message } = valueEditor.editor.vim
  if (message !== undefined) {
    notify(state, message, "warning")
  }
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
  focus: ({ valueEditor }) =>
    valueEditor === null ? null : { component: valueEditorComponent, modal: true },
  mode: ({ valueEditor }) => valueEditor?.editor.vim.mode ?? null,
  input,
}
