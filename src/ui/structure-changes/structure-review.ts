// The review of a change of structure: the SQL that the engine wrote for it, which the user reads
// before it runs.
import {
  type Connection,
  ConnectionError,
  isCancelled,
  RefusedError,
  type RelationRef,
  type ServerError,
  type StructureChange,
  type StructureOffers,
  type StructurePlan,
  type StructureResult,
  type StructureRules,
  type TableParts,
  visible,
} from "../../core/index.ts"
import { engineOf } from "../../engines/index.ts"
import { focusPanel, notify, openObject } from "../actions.ts"
import { busy, cancelBusy } from "../busy.ts"
import { explainError } from "../capability.ts"
import { confirm, type FormNote } from "../components/dialog.ts"
import type { App } from "../panel.ts"
import { describeProfile } from "../profile-name.ts"
import { Script } from "../review/script.ts"
import { type ReviewLine, refusalLines } from "../review/script-box.ts"
import { sentence } from "../session.ts"
import type { AppState } from "../state.ts"
import { followChange, recordChange } from "./after-change.ts"

/** The name of the overlay in the contexts of the keymap, inside that of the review of the queue. */
export const structureReviewComponent = "structure-review"

/** What a change is made from, when its form opens. It is only right on that connection. */
export interface ChangeBase {
  readonly connection: Connection
  /** Its number, as `state.session.connectionId`. */
  readonly connectionId: number
  readonly rules: StructureRules
  /** What the forms of this server have. */
  readonly offers: StructureOffers
  /** The table as the catalog has it, or null for a new one. */
  readonly table: TableParts | null
}

/** The name of a table for the user. */
export function tableName({ schema, name }: RelationRef): string {
  return visible(`${schema}.${name}`)
}

/**
 * Shows again what the change was asked with, as it was filled.
 *
 * @param why what went wrong, to say there, or null.
 */
export type GoBack = (why: FormNote | null) => void

/** What is done to the table, in the words of the title, of what runs and of what is said after. */
interface Words {
  readonly title: string
  readonly running: string
  readonly done: string
}

function wordsOf(change: StructureChange): Words {
  const name = tableName(change.relation)
  switch (change.kind) {
    case "create-table":
      return { title: `Create ${name}`, running: `Creating ${name}`, done: `${name} is created.` }
    case "drop-table":
      return { title: `Drop ${name}`, running: `Dropping ${name}`, done: `${name} is dropped.` }
    case "rename-table": {
      const to = tableName({ schema: change.relation.schema, name: change.name })
      return { title: `Rename ${name}`, running: `Renaming ${name}`, done: `${name} is now ${to}.` }
    }
    default:
      return { title: `Change ${name}`, running: `Changing ${name}`, done: `${name} is changed.` }
  }
}

/** All that a plan sends, in order, and where its `statements` start. What it only reads is left out. */
function scriptOf(
  { before, statements, after, transaction }: StructurePlan,
  words: { readonly begin: string; readonly commit: string },
): { readonly sent: readonly string[]; readonly first: number } {
  const first = before.length + (transaction ? 1 : 0)
  const sent = [
    ...before,
    ...(transaction ? [words.begin] : []),
    ...statements.map(({ sql }) => sql),
    ...(transaction ? [words.commit] : []),
    ...after,
  ]
  return { sent: sent.map((sql) => `${sql};`), first }
}

/** Why the change did not run to its end. */
interface Failure {
  /** The place in the script of the statement that failed, or -1. */
  readonly place: number
  readonly lines: readonly ReviewLine[]
}

/** A change, and the SQL that makes it once the engine wrote it. */
export class StructureReview {
  readonly base: ChangeBase
  readonly change: StructureChange
  readonly words: Words
  readonly back: GoBack | null
  /** Null until the engine wrote it. */
  plan: StructurePlan | null = null
  script: Script
  failure: Failure | null = null
  running = false
  /** Whether the table may already be changed: this SQL must not run again. */
  spent = false
  /** The place of the first statement of the plan in the script. */
  #first = 0

  constructor(base: ChangeBase, change: StructureChange, back: GoBack | null) {
    this.base = base
    this.change = change
    this.words = wordsOf(change)
    this.back = back
    this.script = new Script([], engineOf(base.connection.target).dialect)
  }

  /** Whether `Enter` runs the SQL. */
  get ready(): boolean {
    return this.plan !== null && !this.running && !this.spent
  }

  /** The SQL on the screen, as one text. */
  get text(): string {
    return this.script.statements.join("\n\n")
  }

  show(plan: StructurePlan): void {
    const { dialect } = engineOf(this.base.connection.target)
    const { sent, first } = scriptOf(plan, dialect.transaction)
    this.#first = first
    this.script = new Script(sent, dialect)
    this.plan = plan
  }

  /**
   * Says why it stopped, and shows the statement at fault.
   *
   * @param statement its place in the plan, or null when it is none of them.
   */
  fail(statement: number | null, lines: readonly ReviewLine[]): void {
    const place = statement === null ? -1 : this.#first + statement
    this.failure = { place, lines }
    if (place >= 0) {
      this.script.goTo(place)
    }
  }
}

/** Whether a review still has the connection that it was made on. */
function isOnItsConnection({ session }: AppState, { connectionId }: ChangeBase): boolean {
  return session.connectionId === connectionId
}

/**
 * Asks the engine for the SQL of a change, and shows it. Nothing runs before the user says so.
 *
 * @param base what `startChange` gave for the same table.
 * @param back what `Esc` does besides closing the review, or null. It is also called when the engine
 * refuses the change, with its reason.
 */
export function openStructureReview(
  app: App,
  base: ChangeBase,
  change: StructureChange,
  back: GoBack | null,
): void {
  const { state } = app
  if (!isOnItsConnection(state, base)) {
    notify(
      state,
      "This was about a connection that is closed. Start again from the table.",
      "warning",
    )
    return
  }
  const review = new StructureReview(base, change, back)
  state.structureReview = review
  state.grid?.stopCounting()
  app.run(async () => {
    const { connection, rules, table } = base
    try {
      const plan = await busy(app, { label: "Writing the SQL" }, (signal) =>
        rules.plan(connection, change, table, { signal }),
      )
      review.show(plan)
    } catch (error) {
      // Closed meanwhile, by the user or with its connection: nobody waits for it any more.
      if (state.structureReview !== review) {
        return
      }
      state.structureReview = null
      const text = isCancelled(error) ? null : sentence(explainError(state, error))
      if (back !== null) {
        back(text === null ? null : { level: "error", text })
      } else if (text !== null) {
        notify(state, text, "error")
      }
    }
  })
}

/** Runs the SQL of the review. Asks first when something is lost for good. */
export function runStructureReview(app: App, review: StructureReview): void {
  const { state } = app
  const { plan } = review
  if (plan === null || review.running) {
    return
  }
  if (review.spent) {
    const text = "The table may already be changed. Go back, and look at it before you try again."
    notify(state, text, "warning")
    return
  }
  const { losses } = plan
  if (losses.length === 0) {
    start(app, review, plan)
    return
  }
  app.run(async () => {
    const agreed = await confirm(app, {
      title: `${review.words.title}?`,
      message: [...losses.map(visible), "This cannot be undone."].join("\n"),
      yes: "Run",
      danger: true,
    })
    if (agreed && state.structureReview === review) {
      start(app, review, plan)
    }
  })
}

/** Runs the plan on the connection that it was made on, and on no other. */
function start(app: App, review: StructureReview, plan: StructurePlan): void {
  const { state } = app
  const { run } = state
  // Must never happen: the review goes with its connection.
  if (!isOnItsConnection(state, review.base)) {
    const here = describeProfile(state) ?? "this server"
    const text = `Nothing was changed: this was made on another connection, not on ${here}.`
    review.fail(null, [{ text, tone: "error" }])
    return
  }
  if (run.running) {
    const text = "A statement is still running. Cancel it first, or wait for it to end."
    notify(state, text, "warning")
    return
  }
  review.running = true
  review.failure = null
  // Neither another statement nor the end of the connection may come in the middle.
  run.running = true
  state.grid?.stopCounting()
  app.run(async () => {
    try {
      await change(app, review, plan)
    } finally {
      review.running = false
      run.running = false
    }
  })
}

async function change(app: App, review: StructureReview, plan: StructurePlan): Promise<void> {
  const { state, services } = app
  const { base, words } = review
  const at = services.clock.now()
  let result: StructureResult
  try {
    result = await busy(app, { label: words.running }, (signal) =>
      services.data.changeStructure(base.connection, plan, { signal }),
    )
  } catch (error) {
    if (isCancelled(error)) {
      notify(state, "Cancelled. Nothing was changed.")
      const end = { at, outcome: "cancelled", reason: "", kept: 0, statement: null } as const
      await recordChange(app, plan, end)
      return
    }
    const reason = explainError(state, error)
    stop(app, review, null, reason, null, error instanceof ConnectionError)
    // What we refuse was not sent.
    if (!(error instanceof RefusedError)) {
      await recordChange(app, plan, { at, outcome: "failed", reason, kept: 0, statement: null })
    }
    return
  }
  if (!result.ok) {
    const { statement, message, kept, error } = result
    stop(app, review, statement, message, error, kept > 0)
    const reason = error?.message ?? message
    await recordChange(app, plan, { at, outcome: "failed", reason, kept, statement })
    return
  }
  state.structureReview = null
  notify(state, words.done, "success")
  // Said after the change, which is done whatever became of the settings.
  if (result.warning !== null) {
    notify(state, sentence(result.warning), "warning")
  }
  followChange(app, review.change, base.table, true)
  await recordChange(app, plan, { at, outcome: "done", reason: "", kept: 0, statement: null })
}

/**
 * Says why the plan stopped.
 *
 * @param uncertain whether the table may be changed all the same.
 */
function stop(
  app: App,
  review: StructureReview,
  statement: number | null,
  message: string,
  error: ServerError | null,
  uncertain: boolean,
): void {
  review.fail(statement, refusalLines(message, error))
  if (uncertain) {
    review.spent = true
    followChange(app, review.change, review.base.table, false)
  }
}

/** Goes back to the form as it was filled, or cancels what runs. */
export function leaveStructureReview(app: App, review: StructureReview): void {
  const { state } = app
  if (review.running) {
    cancelBusy(state)
    return
  }
  if (review.plan === null) {
    // The engine is still writing the SQL. Nobody waits for it any more.
    cancelBusy(state)
  }
  state.structureReview = null
  const { back, failure, base } = review
  if (back !== null && isOnItsConnection(state, base)) {
    const text = (failure?.lines ?? []).map((line) => line.text).join(" ")
    back(text === "" ? null : { level: "error", text })
  }
}

/** Leaves the review for the SQL panel, with all of its SQL in a new buffer, to change it by hand. */
export function editStructureReview(app: App, review: StructureReview): void {
  const { state } = app
  if (review.plan === null || review.running) {
    return
  }
  state.structureReview = null
  openObject(state, { kind: "query", title: "scratch" }, review.text)
  focusPanel(state, "sql")
}

/** Copies all the SQL of the review. */
export function copyStructureReview(app: App, review: StructureReview): void {
  const { state, services } = app
  if (review.plan === null) {
    return
  }
  const { text } = review
  app.run(async () => {
    try {
      await services.clipboard.write(text)
    } catch (error) {
      throw new Error(`The SQL was not copied. The system clipboard failed: ${sentence(error)}`)
    }
    notify(state, "Copied the SQL.", "success")
  })
}
