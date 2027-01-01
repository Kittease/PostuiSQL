import type { Feature } from "../panel.ts"
import { cellEditorComponent, cellSuggestionsComponent, closeCellEditor } from "./cell-editor.ts"
import { drawCellEditor } from "./draw.ts"
import { followCellText } from "./referenced-rows.ts"

/** The value being typed, over its cell. Until it is queued or left, the panels get no key. */
export const cellEditorFeature: Feature = {
  draw: (screen, { state }) => drawCellEditor(screen, state),
  focus: ({ cellEditor }) =>
    cellEditor === null
      ? null
      : cellEditor.suggestions.items.length > 0
        ? { component: cellSuggestionsComponent, around: cellEditorComponent, modal: true }
        : { component: cellEditorComponent, modal: true },
  mode: () => "insert",
  type: (app, key) => {
    const { cellEditor: editor } = app.state
    if (editor === null) {
      return false
    }
    const { text, special } = editor
    const used = editor.type(key)
    if (editor.text !== text || editor.special !== special) {
      followCellText(app, editor)
    }
    return used
  },
  close: ({ state }) => closeCellEditor(state),
}
