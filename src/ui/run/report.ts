// What a run did, in words: for the status line, and for the Results tab.
import { truncate } from "tui"
import { type Notice, type TransactionState, visible } from "../../core/index.ts"
import type { Statement, StatementRisk } from "../../sql/statements.ts"
import type { RunState, StatementResult } from "./run.state.ts"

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

/** Writes a duration: `12 ms`, `12.3 s`. */
export function writeDuration(ms: number): string {
  return ms < 10_000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`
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

/**
 * What the Results tab says about the last run: what failed, what each statement did, and whether a
 * transaction is open. Empty before the first run.
 */
export function reportOf(
  { results, failure }: RunState,
  transaction: TransactionState,
): readonly ReportLine[] {
  const lines: ReportLine[] = []
  if (failure !== null) {
    lines.push({ text: failure.message, tone: "error" })
    if (failure.detail !== null) {
      lines.push({ text: `Detail: ${failure.detail}`, tone: "text" })
    }
    if (failure.hint !== null) {
      lines.push({ text: `Hint: ${failure.hint}`, tone: "text" })
    }
  }
  if (transaction === "in-transaction") {
    const text = "A transaction is open. COMMIT keeps its changes, ROLLBACK drops them."
    lines.push({ text, tone: "warning" })
  } else if (transaction === "failed") {
    const text = "An error broke the transaction that is open. Run ROLLBACK to end it."
    lines.push({ text, tone: "warning" })
  }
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
