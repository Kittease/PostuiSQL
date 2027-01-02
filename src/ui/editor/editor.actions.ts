// The commands of the editor as actions of the app, for the help, the hints and the settings.
import type { Dialect, Services } from "../../core/index.ts"
import { splitStatements } from "../../sql/statements.ts"
import type { Action, Binding, Context, Focus, Hint, Keymap } from "../keymap/keymap.ts"
import { formatInBuffer, statementLines } from "./format.ts"
import { Macros } from "./macros.ts"
import type { Registers } from "./registers.ts"
import { LastChange } from "./repeat.ts"
import { objectCommands, type Vim, type VimCommand, type VimOptions, vimCommands } from "./vim.ts"

export const order = 30

/**
 * Where the keys of the editor are looked up. The text objects are around it: a user who gave `i` or
 * `a` to a motion keeps it, and the objects that start with that key wait for others.
 */
const place: Focus = { panel: "sql", component: "editor", around: "text-objects" }

/** The commands of the hint line. */
const hints: ReadonlyMap<string, Hint> = new Map([
  ["editor.insert", { label: "insert" }],
  ["editor.visual", { label: "select" }],
  ["editor.leave-visual", { label: "stop selecting" }],
  ["editor.leave-insert", { label: "normal mode" }],
])

function actionOf({ id, description, bindings }: VimCommand, context: Context): Action {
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
  return [
    ...vimCommands.map((command) => actionOf(command, "component:editor")),
    ...objectCommands.map((command) => actionOf(command, "component:text-objects")),
  ]
}

/**
 * What every editor of a connection is made with. They share the last change and the macro
 * that is recorded, and follow the keys of the keymap.
 *
 * @param register the registers, which the editors of every connection share.
 * @param autoPairs whether to close the brackets and the quotes that are typed in SQL.
 * @param dialect gives that of the SQL panel, which changes with the connection.
 * @param withMark finds the editor that has a capital mark, and shows it when it is asked to.
 */
export function editorOptions(
  services: Services,
  keymap: Keymap,
  register: Registers,
  onClipboardError: (error: unknown) => void,
  autoPairs: () => boolean,
  dialect: () => Dialect,
  withMark: (name: string, show: boolean) => Vim | undefined,
): VimOptions {
  return {
    clipboard: { write: (text) => services.clipboard.write(text) },
    onClipboardError,
    readClipboard: () => services.clipboard.read(),
    register,
    lastChange: new LastChange(),
    macros: new Macros(),
    withMark,
    format: (buffer, lines) => formatInBuffer(buffer, lines, dialect()),
    linesToFormat: (buffer, lines) => statementLines(buffer, lines, dialect()),
    statements: (buffer) => splitStatements(buffer.text, dialect()),
    bindings: (mode) => keymap.reachable(mode, place),
    autoPairs,
  }
}
