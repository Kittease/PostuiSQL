// What a run did, in words: for the status line, and for the Results tab.
import { truncate } from "tui"
import {
  type Dialect,
  type Notice,
  type StatementRisk,
  type TransactionState,
  visible,
} from "../../core/index.ts"
import type { Statement } from "../../sql/statements.ts"
import { writeDuration } from "../duration.ts"
import type { Notification } from "../state.ts"
import type { RunFailure, RunState, StatementResult } from "./run.state.ts"

/** A line of a report. */
export interface ReportLine {
  readonly text: string
  readonly tone: "text" | "muted" | "warning" | "error"
}

/** The columns a statement takes when it is quoted in a sentence. */
const excerptWidth = 60

/** A statement on one line, cut when it is long. */
export function excerptOf(sql: string): string {
  return truncate(visible(sql.replace(/\s+/g, " ")), excerptWidth)
}

/** What a run that went to its end did: `UPDATE 3 in 12 ms`. */
export function summaryOf(results: readonly StatementResult[]): string {
  const total = writeDuration(results.reduce((sum, { durationMs }) => sum + durationMs, 0))
  const last = results.at(-1)?.command ?? ""
  return results.length === 1
    ? `${last} in ${total}`
    : `${results.length} statements in ${total}. The last one: ${last}`
}

const consequences: Readonly<Record<StatementRisk, string>> = {
  "update-without-where": "It has no WHERE: it can change every row.",
  "delete-without-where": "It has no WHERE: it can delete every row.",
  drop: "It drops an object of the database, with what is in it.",
  truncate: "It deletes every row.",
  replace: "It deletes the rows that have the same key as those it writes.",
  damage: "With this setting, the database can be damaged.",
}

/** Statements to confirm that are described one by one. The others are only counted. */
const describedRisks = 3

/** Says what the statements to confirm can do. */
export function describeRisks(statements: readonly Statement[]): string {
  const described = statements
    .slice(0, describedRisks)
    .map(({ text, risks }) =>
      [excerptOf(text), ...risks.map((risk) => consequences[risk])].join("\n"),
    )
  const left = statements.length - described.length
  if (left > 0) {
    described.push(`And ${left} more like ${left === 1 ? "this" : "these"}.`)
  }
  return described.join("\n\n")
}

/** Whether a transaction of the user is open after a statement that is about one. */
function isOpenAfter(text: string, isOpen: boolean): boolean {
  if (/^(?:begin|start)\b/i.test(text)) {
    return true
  }
  const isEnd =
    /^(?:commit|end|abort|rollback)\b/i.test(text) &&
    !/^rollback\s+(?:\w+\s+)?to\b/i.test(text) &&
    !/\band\s+chain\b/i.test(text)
  return isOpen && !isEnd
}

/**
 * The statements that would commit a transaction of the user, without being told to.
 *
 * @param isOpen whether one is open before the first statement.
 */
export function committedBy(
  statements: readonly Statement[],
  isOpen: boolean,
  dialect: Dialect,
): readonly Statement[] {
  const found: Statement[] = []
  let open = isOpen
  for (const statement of statements) {
    const { kind, text } = statement
    if (kind === "transaction") {
      open = isOpenAfter(text, open)
    } else if (dialect.commits(kind, text)) {
      if (open) {
        found.push(statement)
      }
      open = false
    }
  }
  return found
}

/** Says that what came before these statements can no longer be undone. */
export function describeCommits(statements: readonly Statement[], dialect: Dialect): string {
  const quoted = statements.map(({ text }) => excerptOf(text))
  const { rollback } = dialect.transaction
  return [
    ...quoted,
    `It commits the transaction that is open: ${rollback} will no longer undo what was done before it.`,
  ].join("\n")
}

/** Says that statements which wrote something would do it again. */
export function describeRepeat(statements: readonly Statement[]): string {
  const quoted = statements.map(({ text }) => excerptOf(text))
  return [...quoted, "It changes the database, and would do it a second time."].join("\n")
}

function noticeLine({ severity, message, detail, hint }: Notice): ReportLine {
  const parts = [`${severity}: ${message}`]
  if (detail !== null) {
    parts.push(`Detail: ${detail}`)
  }
  if (hint !== null) {
    parts.push(`Hint: ${hint}`)
  }
  const text = parts.map(visible).join(" · ")
  return { text, tone: severity === "WARNING" ? "warning" : "muted" }
}

/** The most lines of notices above the rows of a statement. */
const noticesAboveRows = 3

function failureLines({ message, detail, hint, outdated }: RunFailure): ReportLine[] {
  const lines: ReportLine[] = [{ text: message, tone: outdated ? "text" : "error" }]
  if (detail !== null) {
    lines.push({ text: `Detail: ${detail}`, tone: "text" })
  }
  if (hint !== null) {
    lines.push({ text: `Hint: ${hint}`, tone: "text" })
  }
  return lines
}

function transactionLines(transaction: TransactionState): ReportLine[] {
  switch (transaction) {
    case "idle":
      return []
    case "in-transaction": {
      const text = "A transaction is open. COMMIT keeps its changes, ROLLBACK drops them."
      return [{ text, tone: "warning" }]
    }
    case "failed": {
      const text = "An error broke the transaction that is open. Run ROLLBACK to end it."
      return [{ text, tone: "warning" }]
    }
  }
}

/**
 * What is written above the rows of the last statement that gave some: what failed since, until the
 * user dismisses its message, then the open transaction, then what the server said.
 */
export function linesAboveRows(
  { results, failure }: RunState,
  transaction: TransactionState,
  notifications: readonly Notification[],
): readonly ReportLine[] {
  const isShown = notifications.some(
    ({ level, message }) => level === "error" && message === failure?.message,
  )
  const notices = results.flatMap((result) => result.notices)
  const lines = [
    ...(failure !== null && isShown ? failureLines(failure) : []),
    ...transactionLines(transaction),
    ...notices.slice(0, noticesAboveRows).map(noticeLine),
  ]
  const left = notices.length - noticesAboveRows
  if (left > 0) {
    lines.push({ text: `And ${left} more ${left === 1 ? "notice" : "notices"}.`, tone: "muted" })
  }
  return lines
}

/**
 * What the Results tab says about the last run when it gave no rows: what failed, what each statement did, and whether a
 * transaction is open. Empty before the first run.
 */
export function reportOf(
  { results, failure }: RunState,
  transaction: TransactionState,
): readonly ReportLine[] {
  const lines = [
    ...(failure === null ? [] : failureLines(failure)),
    ...transactionLines(transaction),
  ]
  // A run that failed at once left the results of the one before: they are not about this one.
  const own = failure === null || failure.number > 1 ? results : []
  for (const { sql, command, durationMs, notices } of own) {
    const quoted = own.length === 1 ? "" : ` · ${excerptOf(sql)}`
    lines.push({ text: `${command} · ${writeDuration(durationMs)}${quoted}`, tone: "text" })
    for (const notice of notices) {
      lines.push(noticeLine(notice))
    }
  }
  return lines
}
