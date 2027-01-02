// The keys that edit a value over the panels, and those that work there besides those of the editor.
import { openLine } from "../command-line/line.ts"
import { type Commands, createCommands } from "../command-line/registry.ts"
import { outsideEditor } from "../editor/external-editor.actions.ts"
import { inGrid } from "../grid/grid.actions.ts"
import type { Action, Hint, Mode } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import type { AppState } from "../state.ts"
import {
  editValue,
  editWhereItFits,
  leaveValue,
  queueEdited,
  valueEditorComponent,
} from "./value-editor.ts"

/** After the key that edits a value in its cell. */
export const order = 39

/** What can be typed after `:` while a value is edited. The commands of the app are for the panels. */
function valueCommands(state: AppState): Commands {
  const commands = createCommands()
  commands.register({
    name: "w",
    aliases: ["wq", "x"],
    description: "queue the value",
    run: () => queueEdited(state),
  })
  commands.register({
    name: "q",
    aliases: ["q!", "quit", "quit!"],
    description: "leave the value as it was",
    run: () => leaveValue(state),
  })
  return commands
}

/** The actions that edit a value over the panels. */
export function valueEditorActions(app: App): readonly Action[] {
  const { state } = app
  const commands = valueCommands(state)
  const openOutside = outsideEditor(app)

  function inEditor(
    name: string,
    description: string,
    keys: string,
    modes: readonly Mode[],
    hint: Hint | undefined,
    run: () => void,
  ): Action {
    const action: Action = {
      id: `value.${name}`,
      description,
      bindings: [{ context: `component:${valueEditorComponent}`, keys, modes }],
      run,
    }
    if (hint !== undefined) {
      action.hint = hint
    }
    return action
  }

  return [
    {
      id: "grid.edit-fit",
      description: "edit the value, in a larger editor if long",
      bindings: [inGrid("enter", ["normal"])],
      edits: true,
      run: () => editWhereItFits(state),
    },
    {
      id: "grid.edit-value",
      description: "edit the value in the larger editor",
      bindings: [inGrid("E", ["normal"])],
      edits: true,
      run: () => editValue(state),
    },
    inEditor(
      "queue",
      "queue the text as the value of the cell",
      "ctrl+s",
      ["normal", "insert", "visual"],
      { label: "queue" },
      () => queueEdited(state),
    ),
    inEditor(
      "open-external",
      "open the value in $EDITOR",
      "ctrl+e",
      ["normal"],
      { label: "$EDITOR" },
      () => {
        const { valueEditor } = state
        if (valueEditor !== null) {
          openOutside(valueEditor.editor.vim, valueEditor.language)
        }
      },
    ),
    inEditor(
      "command",
      "type :w to queue, or :q to cancel",
      ":",
      ["normal", "visual"],
      undefined,
      () => openLine(state.commandLine, commands),
    ),
    inEditor(
      "cancel",
      "go to normal mode, then leave the value",
      "ctrl+c",
      ["normal", "insert", "visual", "command"],
      { label: "cancel", pinned: true },
      () => {
        const vim = state.valueEditor?.editor.vim
        if (vim === undefined || (vim.mode === "normal" && vim.playing === undefined)) {
          leaveValue(state)
        } else {
          vim.settle()
        }
      },
    ),
  ]
}
