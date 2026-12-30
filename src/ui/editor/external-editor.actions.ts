// The text of the SQL panel, or of another editor, in the program of the user, such as vim or VS Code.
import type { TextLanguage } from "../../core/index.ts"
import { notify } from "../actions.ts"
import type { Action } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import type { Vim } from "./vim.ts"

/** After the other keys of the editor. */
export const order = 35

/** Opens the text of an editor in the external one, and takes back what was saved there. */
async function editOutside(app: App, vim: Vim, language: TextLanguage): Promise<void> {
  const { state, services } = app
  const before = vim.buffer.text
  await app.lendTerminal(async () => {
    const { command } = state.settings.editor
    const edited = await services.externalEditor.edit(before, command, language)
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

/**
 * Makes what `Ctrl+e` runs: it opens the text of an editor in the external one, a single time until
 * that one is closed.
 */
export function outsideEditor(app: App): (vim: Vim, language: TextLanguage) => void {
  let open = false
  return (vim, language) => {
    if (open) {
      return
    }
    open = true
    app.run(async () => {
      try {
        await editOutside(app, vim, language)
      } finally {
        open = false
      }
    })
  }
}

/** The action that opens the external editor. */
export function externalEditorActions(app: App): readonly Action[] {
  const open = outsideEditor(app)
  return [
    {
      id: "editor.open-external",
      description: "open the text in $EDITOR",
      hint: { label: "$EDITOR" },
      bindings: [{ context: "component:editor", keys: "ctrl+e" }],
      run: () => open(app.state.editor.vim, "sql"),
    },
  ]
}
