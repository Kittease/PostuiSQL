// Leaving the interface without losing work: one question tells everything that quitting would lose.
import { truncate, widthOf } from "tui"
import type { TransactionWords } from "../../core/index.ts"
import { focusPanel } from "../actions.ts"
import type { BufferContent } from "../buffers/buffers.state.ts"
import { contentOf, nameOf } from "../buffers/buffers.ts"
import { countChanges } from "../changes.ts"
import { confirm, type SelectOptions, select } from "../components/dialog.ts"
import { isModified } from "../editor/editor.ts"
import { dialectOf } from "../engine.ts"
import { wasTyped } from "../filter/typed.ts"
import type { App } from "../panel.ts"
import { isShown } from "../panel-sizes/arrangement.ts"
import { saveSnippet } from "../queries/save.ts"
import { openReview } from "../review/review.ts"
import { hasOpenTransaction } from "../session.ts"
import type { AppState } from "../state.ts"

/** What quitting would lose. */
export interface Unsaved {
  /** The snippets whose text is not the one of their file. */
  readonly snippets: readonly BufferContent[]
  /** The tables and the scratch queries in which the user typed: they have no file. */
  readonly texts: readonly BufferContent[]
  /** How many changes of rows are queued. */
  readonly changes: number
  readonly transaction: boolean
}

/** Whether something would be lost. */
export function hasUnsaved({ snippets, texts, changes, transaction }: Unsaved): boolean {
  return snippets.length + texts.length + changes > 0 || transaction
}

/** What is about to lose it, in the words of the question. */
export interface Leaving {
  readonly title: string
  /** As in `Roll back and quit`. */
  readonly verb: string
  /** As in `Quit without saving`. */
  readonly capital: string
  /** As in `Quitting rolls it back`. */
  readonly doing: string
}

/** Closing PostuiSQL. */
export const quitting: Leaving = {
  title: "Quit",
  verb: "quit",
  capital: "Quit",
  doing: "Quitting",
}

/** Finds what quitting would lose, in the buffers that are not on the screen too. */
export function unsavedOf(state: AppState): Unsaved {
  const snippets: BufferContent[] = []
  const texts: BufferContent[] = []
  for (const buffer of state.buffers.list) {
    const content = contentOf(state, buffer)
    const { open, editor, filter } = content
    if (open?.kind === "snippet") {
      if (isModified(editor)) {
        snippets.push(content)
      }
    } else if (wasTyped(editor, filter, dialectOf(state)) && editor.vim.buffer.text.trim() !== "") {
      texts.push(content)
    }
  }
  const { length } = state.queue.changes
  return { snippets, texts, changes: length, transaction: hasOpenTransaction(state) }
}

/** The columns that one name can take, and all of them: about two lines of the question. */
const nameWidth = 40
const namesWidth = 110

/** Lists names as far as they fit in `width` columns, then says how many others there are. */
export function listNames(names: readonly string[], width = namesWidth): string {
  let listed = ""
  for (const [index, name] of names.entries()) {
    const next = `${index === 0 ? "" : ", "}${truncate(name, nameWidth)}`
    if (widthOf(listed + next) > width) {
      return `${listed} and ${names.length - index} more`
    }
    listed += next
  }
  return listed
}

const namesOf = (contents: readonly BufferContent[], width = namesWidth) =>
  listNames(
    contents.map(({ open }) => nameOf(open)),
    width,
  )

/** Says what quitting would lose, each kind on lines of its own. */
function describe(
  { snippets, texts, changes, transaction }: Unsaved,
  { commit }: TransactionWords,
  { doing }: Leaving,
): string {
  const sentences: string[] = []
  if (snippets.length > 0) {
    const count = snippets.length === 1 ? "1 snippet is" : `${snippets.length} snippets are`
    sentences.push(`${count} not saved: ${namesOf(snippets)}.`)
  }
  if (texts.length > 0) {
    sentences.push(
      `What you typed in ${namesOf(texts)} is not in a file: keep it with :saveas <name>.`,
    )
  }
  if (changes > 0) {
    sentences.push(`${countChanges(changes)} not written to the database yet.`)
  }
  if (transaction) {
    sentences.push(
      `A transaction is open. ${doing} rolls it back: run ${commit} first to keep its changes.`,
    )
  }
  return sentences.join("\n")
}

/** A connection, and what quitting would make it lose. */
interface Losing {
  readonly app: App
  readonly unsaved: Unsaved
}

/** How many connections can also have the names of what they lose: with more, only numbers fit. */
const mostNamed = 3

/** Says what one connection among several would lose, after its name: `shop-prod: 2 queued changes.` */
function describeLosing({ app, unsaved }: Losing, hasNames: boolean): string {
  const { snippets, texts, changes, transaction } = unsaved
  const parts: string[] = []
  const add = (count: number, what: string, contents: readonly BufferContent[]) => {
    if (count > 0) {
      const names = hasNames && contents.length > 0 ? ` (${namesOf(contents, nameWidth + 5)})` : ""
      parts.push(`${count} ${what}${count === 1 ? "" : "s"}${names}`)
    }
  }
  add(snippets.length, "unsaved snippet", snippets)
  add(texts.length, "unsaved text", texts)
  add(changes, "queued change", [])
  if (transaction) {
    parts.push("an open transaction")
  }
  const name = app.state.connections.items.find(({ id }) => id === app.id)?.name ?? ""
  return `${truncate(name, nameWidth)}: ${parts.join(", ")}.`
}

/** Says what quitting would lose in several connections, with a line for each of them. */
function describeAll(losing: readonly Losing[], { texts, transaction }: Unsaved): string {
  const lines = losing.map((one) => describeLosing(one, losing.length <= mostNamed))
  if (texts.length > 0) {
    lines.push("Keep a text with :saveas <name>.")
  }
  if (transaction) {
    lines.push("Quitting rolls back what is not committed.")
  }
  return lines.join("\n")
}

/** What the first answer does: it saves what can be, and quits unless changes are to be reviewed. */
function saveLabel({ snippets, texts, changes }: Unsaved, { verb }: Leaving): string {
  if (snippets.length === 0) {
    return "Review and apply them"
  }
  const what = snippets.length === 1 ? "the snippet" : "the snippets"
  if (changes > 0) {
    return `Save ${what}, then review the changes`
  }
  return texts.length > 0 ? `Save only ${what} and ${verb}` : `Save ${what} and ${verb}`
}

type Answer = "save" | "lose" | "stay"

/** The question, when something can be saved or applied. */
function choicesFor(unsaved: Unsaved, message: string, leaving: Leaving): SelectOptions {
  const { snippets, texts } = unsaved
  const { title, verb, capital } = leaving
  const isQueueOnly = snippets.length === 0 && texts.length === 0
  const lose = isQueueOnly ? `Discard them and ${verb}` : `${capital} without saving`
  return {
    title,
    message,
    options: [
      { value: "save", label: saveLabel(unsaved, leaving) },
      { value: "lose", label: lose },
      { value: "stay", label: "Stay" },
    ],
    // Reviewing the changes loses nothing. Any other answer than to stay can.
    value: isQueueOnly ? "save" : "stay",
  }
}

/** @param message what would be lost: all of `unsaved`. */
async function ask(app: App, unsaved: Unsaved, message: string, leaving: Leaving): Promise<Answer> {
  const { snippets, texts, changes } = unsaved
  const { title, verb, capital } = leaving
  if (snippets.length > 0 || changes > 0) {
    const answer = await select(app, choicesFor(unsaved, message, leaving))
    return answer === "save" || answer === "lose" ? answer : "stay"
  }
  const agreed = await confirm(app, {
    title,
    message,
    yes: texts.length > 0 ? `${capital} without saving` : `Roll back and ${verb}`,
    no: "Stay",
    danger: true,
  })
  return agreed ? "lose" : "stay"
}

/** Saves snippets one by one. Gives false when one of them still has something to save. */
async function saveAll(app: App, snippets: readonly BufferContent[]): Promise<boolean> {
  for (const content of snippets) {
    if (!(await saveSnippet(app, content))) {
      return false
    }
  }
  // More can have been typed while the files were written.
  return !snippets.some(({ editor }) => isModified(editor))
}

/** Shows the queued changes of a connection, to apply them. */
function reviewChanges(app: App): void {
  const { state } = app
  if (isShown(state, "changes")) {
    focusPanel(state, "changes")
  }
  openReview(app)
}

/**
 * Asks what to do with what closing a connection would lose. Saves what has to be. Gives true when the
 * user gives up what is left, which is still there.
 */
export async function askBeforeLeaving(
  app: App,
  unsaved: Unsaved,
  leaving: Leaving,
): Promise<boolean> {
  const message = describe(unsaved, dialectOf(app.state).transaction, leaving)
  const answer = await ask(app, unsaved, message, leaving)
  if (answer === "stay" || (answer === "save" && !(await saveAll(app, unsaved.snippets)))) {
    return false
  }
  if (answer === "save" && unsaved.changes > 0) {
    reviewChanges(app)
    return false
  }
  return true
}

/** The app of every connection, that on the screen first. */
function everyApp(app: App): App[] {
  const apps: App[] = []
  app.everyWorkspace((one) => {
    apps.push(one)
  })
  return apps
}

/** Undoes every open transaction, drops every queue, and quits. The user has agreed. */
async function giveUpAndQuit(app: App): Promise<void> {
  const apps = everyApp(app)
  for (const { state } of apps) {
    const { connection } = state.session
    if (connection !== null && hasOpenTransaction(state)) {
      await connection.cancel()
      await connection.query(dialectOf(state).transaction.rollback)
    }
  }
  for (const { state } of apps) {
    state.queue.discardAll()
  }
  // Not `close`: the other guards have not been asked. They answer before `quit` returns.
  const { quit } = app.state
  quit.isAgreed = true
  app.quit()
  quit.isAgreed = false
}

/**
 * Saves the snippets of each connection, which comes on the screen: a file that changed brings a
 * question over it. Then goes to the first changes to review, or else quits from where the user was.
 *
 * @param index the connection to save now.
 */
function saveEach(app: App, losing: readonly Losing[], index: number): void {
  const { workspaces } = app
  const next = losing.at(index)
  if (next === undefined) {
    const changed = losing.find(({ unsaved }) => unsaved.changes > 0)?.app
    workspaces.show((changed ?? app).id)
    if (changed === undefined) {
      app.run(() => giveUpAndQuit(app))
    } else {
      reviewChanges(changed)
    }
    return
  }
  const { app: own, unsaved } = next
  const { snippets } = unsaved
  if (snippets.length === 0) {
    saveEach(app, losing, index + 1)
    return
  }
  workspaces.show(own.id)
  // By its own app, which says what goes wrong with its own name.
  own.run(async () => {
    if (await saveAll(own, snippets)) {
      saveEach(app, losing, index + 1)
    }
  })
}

/** Asks one question about all that quitting would lose, over the connection on the screen. */
async function askToQuit(app: App, losing: readonly Losing[]): Promise<void> {
  const all: Unsaved = {
    snippets: losing.flatMap(({ unsaved }) => unsaved.snippets),
    texts: losing.flatMap(({ unsaved }) => unsaved.texts),
    changes: losing.reduce((sum, { unsaved }) => sum + unsaved.changes, 0),
    transaction: losing.some(({ unsaved }) => unsaved.transaction),
  }
  const isAlone = app.state.connections.items.length <= 1
  const message = isAlone
    ? describe(all, dialectOf(app.state).transaction, quitting)
    : describeAll(losing, all)
  const answer = await ask(app, all, message, quitting)
  if (answer === "save") {
    saveEach(app, losing, 0)
  } else if (answer === "lose") {
    await giveUpAndQuit(app)
  }
}

/** Whether quitting loses nothing, or only what the user gave up. Otherwise asks, then quits. */
export function mayQuit(app: App): boolean {
  if (app.state.quit.isAgreed || !hasUnsaved(unsavedOf(app.state))) {
    return true
  }
  const apps = everyApp(app)
  const losing = apps
    .map((one): Losing => ({ app: one, unsaved: unsavedOf(one.state) }))
    .filter(({ unsaved }) => hasUnsaved(unsaved))
  const shown = apps.at(0) ?? app
  shown.run(() => askToQuit(shown, losing))
  return false
}
