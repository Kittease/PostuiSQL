import type { ValueEditor } from "./value-editor.ts"

/** The value being edited over the panels, or null. While there is one, it takes every key. */
export type ValueEditorState = ValueEditor | null

/** Nothing is edited when the app starts. */
export function createValueEditorState(): ValueEditorState {
  return null
}
