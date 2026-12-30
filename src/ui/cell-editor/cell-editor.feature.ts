import type { Feature } from "../panel.ts"
import { cellEditorComponent } from "./cell-editor.ts"
import { drawCellEditor } from "./draw.ts"

/** The value being typed, over its cell. Until it is queued or left, the panels get no key. */
export const cellEditorFeature: Feature = {
  draw: (screen, { state }) => drawCellEditor(screen, state),
  focus: ({ cellEditor }) =>
    cellEditor === null ? null : { component: cellEditorComponent, modal: true },
  mode: () => "insert",
  type: ({ state }, key) => state.cellEditor?.type(key) ?? false,
}
