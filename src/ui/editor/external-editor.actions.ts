// The text of the SQL panel in the editor of the user, such as vim or VS Code.
import { notify } from "../actions.ts"
import type { Action } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"

/** After the other keys of the editor. */
export const order = 35

/** Opens the text of the SQL panel in the external editor, and takes back what was saved there. */
async function editOutside(app: App): Promise<void> {
  const { state, services } = app
  const { value: settings } = await services.config.settings()
  const { vim } = state.editor
  const before = vim.buffer.text
  await app.lendTerminal(async () => {
    const edited = await services.externalEditor.edit(before, settings.editor.command)
    if (!edited.saved) {
      notify(state, edited.reason, "warning")
      return
    }
    vim.replaceText(edited.text)
    if (vim.buffer.text === before) {
      // Also what happens with an editor that does not wait, such as `code` without `--wait`.
      notify(state, "The editor did not change the text.")
    }
  })
}

/** The action that opens the external editor. */
export function externalEditorActions(app: App): readonly Action[] {
  let open = false
  return [
    {
      id: "editor.open-external",
      description: "open the text in $EDITOR",
      hint: { label: "$EDITOR" },
      bindings: [{ context: "component:editor", keys: "ctrl+e" }],
      run: () => {
        if (open) {
          return
        }
        open = true
        app.run(async () => {
          try {
            await editOutside(app)
          } finally {
            open = false
          }
        })
      },
    },
  ]
}
