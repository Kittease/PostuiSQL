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

/** Lists names as far as they fit, then says how many others there are. */
export function listNames(names: readonly string[]): string {
  let listed = ""
  for (const [index, name] of names.entries()) {
    const next = `${index === 0 ? "" : ", "}${truncate(name, nameWidth)}`
    if (widthOf(listed + next) > namesWidth) {
      return `${listed} and ${names.length - index} more`
    }
    listed += next
  }
  return listed
}

const namesOf = (contents: readonly BufferContent[]) =>
  listNames(contents.map(({ open }) => nameOf(open)))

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
function choicesFor(unsaved: Unsaved, words: TransactionWords, leaving: Leaving): SelectOptions {
  const { snippets, texts } = unsaved
  const { title, verb, capital } = leaving
  const isQueueOnly = snippets.length === 0 && texts.length === 0
  const lose = isQueueOnly ? `Discard them and ${verb}` : `${capital} without saving`
  return {
    title,
    message: describe(unsaved, words, leaving),
    options: [
      { value: "save", label: saveLabel(unsaved, leaving) },
      { value: "lose", label: lose },
      { value: "stay", label: "Stay" },
    ],
    // Reviewing the changes loses nothing. Any other answer than to stay can.
    value: isQueueOnly ? "save" : "stay",
  }
}

async function ask(app: App, unsaved: Unsaved, leaving: Leaving): Promise<Answer> {
  const { snippets, texts, changes } = unsaved
  const { title, verb, capital } = leaving
  const words = dialectOf(app.state).transaction
  if (snippets.length > 0 || changes > 0) {
    const answer = await select(app, choicesFor(unsaved, words, leaving))
    return answer === "save" || answer === "lose" ? answer : "stay"
  }
  const agreed = await confirm(app, {
    title,
    message: describe(unsaved, words, leaving),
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

/**
 * Asks what to do with what quitting, or closing a connection, would lose. Saves what has to be.
 * Gives true when the user gives up what is left, which is still there.
 */
export async function askBeforeLeaving(
  app: App,
  unsaved: Unsaved,
  leaving: Leaving,
): Promise<boolean> {
  const { state } = app
  const answer = await ask(app, unsaved, leaving)
  if (answer === "stay" || (answer === "save" && !(await saveAll(app, unsaved.snippets)))) {
    return false
  }
  if (answer === "save" && unsaved.changes > 0) {
    if (isShown(state, "changes")) {
      focusPanel(state, "changes")
    }
    openReview(app)
    return false
  }
  return true
}

/** Undoes the open transaction and drops the queue, once the user has agreed. */
async function giveUp({ state }: App): Promise<void> {
  const { connection } = state.session
  if (connection !== null && hasOpenTransaction(state)) {
    await connection.cancel()
    await connection.query(dialectOf(state).transaction.rollback)
  }
  state.queue.discardAll()
}

/**
 * Asks in each of these connections, one after the other, each question over its own. Nothing is given
 * up before all of them have agreed: to stay in one loses nothing in another.
 *
 * @param index the one to ask now.
 */
function askEach(apps: readonly App[], index: number): void {
  const app = apps.at(index)
  if (app === undefined) {
    return
  }
  const { state, workspaces } = app
  workspaces.show(app.id)
  app.run(async () => {
    if (!(await askBeforeLeaving(app, unsavedOf(state), quitting))) {
      return
    }
    if (index + 1 < apps.length) {
      askEach(apps, index + 1)
      return
    }
    for (const one of apps) {
      await giveUp(one)
    }
    // Not `close`: the other guards have not been asked. They answer before `quit` returns.
    state.quit.isAgreed = true
    app.quit()
    state.quit.isAgreed = false
  })
}

/** Whether quitting loses nothing, or only what the user gave up. Otherwise asks, then quits. */
export function mayQuit(app: App): boolean {
  if (app.state.quit.isAgreed || !hasUnsaved(unsavedOf(app.state))) {
    return true
  }
  const asked: App[] = []
  app.everyWorkspace((one) => {
    if (hasUnsaved(unsavedOf(one.state))) {
      asked.push(one)
    }
  })
  askEach(asked, 0)
  return false
}
