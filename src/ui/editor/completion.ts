// Suggests names while SQL is typed: when the list opens, what it holds, and what accepting does.
import type { Key } from "tui"
import type { CatalogSnapshot } from "../../core/index.ts"
import { complete, type Suggestion } from "../../sql/complete.ts"
import { notify, wrapIndex } from "../actions.ts"
import { dialectOf } from "../engine.ts"
import type { Focus } from "../keymap/keymap.ts"
import { chordOf, typedText } from "../keymap/keys.ts"
import type { App } from "../panel.ts"
import type { AppState } from "../state.ts"
import type { CompletionPopup, CompletionTrigger } from "./completion.state.ts"
import { indexAt } from "./graphemes.ts"

/** The component that has the focus while the list is shown. */
export const completionComponent = "completion"

/** Its keys win over those of the editor, which still gets all the others. */
export const completionFocus: Focus = { panel: "sql", component: completionComponent }

/** The end of a name being typed, or the dot before one. */
const nameEnd = /[a-z0-9_$.\u0080-\uffff]$/i

/** The list on the screen, or null when there is none or when the cursor or the text changed. */
export function shownPopup({ completion, editor, focus }: AppState): CompletionPopup | null {
  const { popup } = completion
  const { mode, buffer } = editor.vim
  if (popup === null || focus !== "sql" || mode !== "insert" || buffer.lines !== popup.lines) {
    return null
  }
  const { line, column } = buffer.cursor
  return line === popup.line && column === popup.column ? popup : null
}

/**
 * Tells the profile of the connection and its database from any other, or gives null without a
 * connection.
 */
function connectedProfile({ profile, session }: AppState): string | null {
  const { connection } = session
  return profile === null || connection === null
    ? null
    : `${profile.scope}/${profile.name}/${connection.target.database}`
}

/** The names of the database of the connection, or null when they are not known. */
function catalogOf(state: AppState): CatalogSnapshot | null {
  const { catalog } = state.completion
  return catalog !== null && catalog.profile === connectedProfile(state) ? catalog.snapshot : null
}

/**
 * Makes the list for the place of the cursor, or gives null when it should not open there.
 *
 * @param kept the suggestion to highlight if it is still in the list, in place of the first one.
 */
function popupAt(
  state: AppState,
  trigger: CompletionTrigger,
  kept: Suggestion | undefined,
): CompletionPopup | null {
  const { vim, highlighter } = state.editor
  const { text, lines, cursor } = vim.buffer
  const offset = vim.buffer.offsetAt(cursor)
  const tokens = highlighter.tokens?.(lines)
  const { start, end, suggestions } = complete(
    text,
    offset,
    catalogOf(state),
    dialectOf(state),
    tokens,
  )
  const [first] = suggestions
  if (first === undefined) {
    return null
  }
  const typed = text.slice(start, offset)
  if (trigger === "name" && typed.toLowerCase() === first.label.toLowerCase()) {
    // The word is complete: Enter must break the line, and not write the same word again.
    return null
  }
  if (trigger === "space" && first.kind !== "relation" && first.kind !== "schema") {
    // After a space, only the places that need a relation are worth interrupting for.
    return null
  }
  const same = suggestions.findIndex(
    ({ kind, text: other }) => kind === kept?.kind && other === kept.text,
  )
  const { line, column } = cursor
  const highlighted = Math.max(0, same)
  return { suggestions, start, end, typed, lines, line, column, highlighted }
}

/** Reads the names of the database, then completes the list that is open or was waiting for them. */
async function loadCatalog(app: App, profile: string): Promise<void> {
  const { state, services } = app
  const { completion } = state
  const { connection } = state.session
  if (connection === null) {
    return
  }
  completion.loading = profile
  let isNew = true
  try {
    const snapshot = await services.catalog.snapshot(connection)
    if (connectedProfile(state) !== profile) {
      return
    }
    // The list on the screen was made with these names, unless they are new.
    isNew = catalogOf(state) !== snapshot
    completion.catalog = { profile, snapshot }
    completion.failed = null
  } catch (error) {
    if (!connection.closed && connectedProfile(state) === profile) {
      completion.failed = profile
      const reason = error instanceof Error ? error.message : String(error)
      notify(state, `Tables and columns are not suggested: ${reason}`, "warning")
    }
    return
  } finally {
    if (completion.loading === profile) {
      completion.loading = null
    }
  }
  const { trigger } = completion
  if (trigger !== null && state.focus === "sql" && state.editor.vim.mode === "insert") {
    if (isNew) {
      const popup = shownPopup(state)
      const moved = popup !== null && popup.highlighted > 0
      const kept = moved ? popup.suggestions[popup.highlighted] : undefined
      completion.popup = popupAt(state, trigger, kept)
    }
    reportNothing(state)
  }
}

/** Answers the user who asked for suggestions where there are none, once that is certain. */
function reportNothing(state: AppState): void {
  const { popup, trigger, loading } = state.completion
  if (trigger === "forced" && popup === null && loading === null) {
    notify(state, "Nothing to suggest here.")
  }
}

/** Opens the list at the cursor if there is something to suggest, or changes what it holds. */
function suggest(app: App, trigger: CompletionTrigger, wasOpen: boolean): void {
  const { state } = app
  const { completion } = state
  completion.trigger = trigger
  completion.popup = popupAt(state, trigger, undefined)
  const profile = connectedProfile(state)
  if (profile === null || completion.loading === profile) {
    return
  }
  if (completion.failed === profile && trigger !== "forced") {
    return
  }
  // The service keeps the catalog, so asking again costs nothing and follows a refresh.
  if (catalogOf(state) === null || completion.popup === null || !wasOpen) {
    app.run(() => loadCatalog(app, profile))
  }
}

/** Closes the list. The next character of a name opens it again. */
export function closeCompletion({ completion }: AppState): void {
  completion.popup = null
  completion.trigger = null
}

/** Opens the list wherever something can be suggested, and says so when nothing can. */
export function forceCompletion(app: App): void {
  suggest(app, "forced", false)
  reportNothing(app.state)
}

/** Highlights the suggestion that many places further, around both ends. */
export function moveCompletion(state: AppState, step: number): void {
  const popup = shownPopup(state)
  if (popup !== null) {
    popup.highlighted = wrapIndex(popup.highlighted + step, popup.suggestions.length)
  }
}

/** Puts the highlighted suggestion in place of what is typed of it, in the same undo step. */
export function acceptCompletion(state: AppState): void {
  const popup = shownPopup(state)
  const chosen = popup?.suggestions[popup.highlighted]
  closeCompletion(state)
  if (popup !== null && chosen !== undefined) {
    const { buffer } = state.editor.vim
    const start = buffer.positionAt(popup.start)
    const end = buffer.positionAt(popup.end)
    buffer.replace({ start, end }, chosen.text)
  }
}

/** Gives a key to the list before the editor. Returns whether it is one of the keys of the list. */
export function takeCompletionKey({ state, keymap }: App, key: Key): boolean {
  const chord = chordOf(key)
  if (chord === null || shownPopup(state) === null) {
    return false
  }
  const isBound = keymap
    .reachable("insert", { component: completionComponent, modal: true })
    .some(({ chords }) => chords[0] === chord)
  if (isBound) {
    keymap.handle(key, "insert", completionFocus)
  }
  return isBound
}

/**
 * Opens, updates or closes the list after a key that the editor was given.
 *
 * @param edited whether the editor used the key in insert mode.
 */
export function followEditorKey(app: App, key: Key, edited: boolean): void {
  if (chordOf(key) === null && key.name !== "paste") {
    // The release of a key, or the mouse.
    return
  }
  const { state } = app
  const { mode, buffer } = state.editor.vim
  const { popup } = state.completion
  closeCompletion(state)
  if (!edited || mode !== "insert" || key.name === "paste") {
    return
  }
  const typed = typedText(key)
  // Erasing goes on with a list that is open, and does not open one. A motion closes it.
  const erased = typed === "" && popup !== null && popup.lines !== buffer.lines
  const { line, column } = buffer.cursor
  const text = buffer.lines[line] ?? ""
  if (typed === " ") {
    suggest(app, "space", popup !== null)
  } else if ((typed !== "" || erased) && nameEnd.test(text.slice(0, indexAt(text, column)))) {
    suggest(app, "name", popup !== null)
  }
}
