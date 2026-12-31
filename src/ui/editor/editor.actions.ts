// The commands of the editor as actions of the app, for the help, the hints and the settings.
import type { Dialect, Services } from "../../core/index.ts"
import type { Action, Binding, Context, Focus, Hint, Keymap } from "../keymap/keymap.ts"
import { formatInBuffer, statementLines } from "./format.ts"
import { Register } from "./operators.ts"
import { type VimCommand, type VimOptions, vimCommands } from "./vim.ts"

export const order = 30

const context: Context = "component:editor"

/** Where the keys of the editor are looked up. */
const place: Focus = { panel: "sql", component: "editor" }

/** The commands of the hint line. */
const hints: ReadonlyMap<string, Hint> = new Map([
  ["editor.insert", { label: "insert" }],
  ["editor.visual", { label: "select" }],
  ["editor.leave-visual", { label: "stop selecting" }],
  ["editor.leave-insert", { label: "normal mode" }],
])

function actionOf({ id, description, bindings }: VimCommand): Action {
  const action: Action = {
    id,
    description,
    bindings: bindings.map(({ keys, modes }): Binding => ({ context, keys, modes })),
    // The editor takes its keys before the keymap, and runs the command itself: only it knows the
    // operator, the count and the character that go with it.
    run: () => {},
  }
  const hint = hints.get(id)
  if (hint !== undefined) {
    action.hint = hint
  }
  return action
}

/** The actions of the editor. */
export function editorActions(): readonly Action[] {
  return vimCommands.map(actionOf)
}

/**
 * What every editor of the app is made with. They share one register, and follow the keys of the
 * keymap.
 *
 * @param autoPairs whether to close the brackets and the quotes that are typed in SQL.
 * @param dialect gives that of the SQL panel, which changes with the connection.
 */
export function editorOptions(
  services: Services,
  keymap: Keymap,
  onClipboardError: (error: unknown) => void,
  autoPairs: () => boolean,
  dialect: () => Dialect,
): VimOptions {
  return {
    clipboard: services.clipboard,
    onClipboardError,
    register: new Register(),
    format: (buffer, lines) => formatInBuffer(buffer, lines, dialect()),
    linesToFormat: (buffer, lines) => statementLines(buffer, lines, dialect()),
    bindings: (mode) => keymap.reachable(mode, place),
    autoPairs,
  }
}
