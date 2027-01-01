// What a statement did, as every engine tells it: these servers send no command tag, so it is made from
// the text of the statement.
import type { Notice, ResultSet, Row } from "../../../core/index.ts"
import type { Statement } from "../../../sql/statements.ts"
import type { TextResult } from "./answers.ts"
import { toField } from "./origins.ts"
import { verbOf } from "./rules.ts"

/** What `CREATE`, `ALTER` and `DROP` are about. */
const object =
  /\b(?:database|event|function|index|package|procedure|role|schema|sequence|server|table|tablespace|trigger|user|view)\b/i

/** The name of a command, such as `SELECT`, `CREATE TABLE` or `SHOW`. */
function nameOf(statement: Statement): string {
  const verb = verbOf(statement)
  switch (statement.kind) {
    case "select":
      return "SELECT"
    case "insert":
      return verb === "REPLACE" ? verb : "INSERT"
    case "update":
      return "UPDATE"
    case "delete":
      return "DELETE"
    case "ddl": {
      const about = /^(?:ALTER|CREATE|DROP)$/.test(verb) ? object.exec(statement.text)?.[0] : null
      return about ? `${verb} ${about.toUpperCase()}` : verb
    }
    case "transaction":
      return verb === "START" ? "START TRANSACTION" : verb
    default:
      return verb
  }
}

/** Whether the command tells how many rows it returned or changed. */
function countsRows(statement: Statement): boolean {
  const { kind } = statement
  const isData = kind === "select" || kind === "insert" || kind === "update" || kind === "delete"
  return isData || verbOf(statement) === "LOAD"
}

/** The command tag of a statement that is over, such as `INSERT 3` or `CREATE TABLE`. */
export function commandOf(statement: Statement, count: number): string {
  return countsRows(statement) ? `${nameOf(statement)} ${count}` : nameOf(statement)
}

/** What there is to show of a statement: a procedure can give several results, or none. */
export function mainResult(results: readonly TextResult[]): TextResult {
  const shown = results.find(({ columns }) => columns.length > 0) ?? results.at(-1)
  if (shown === undefined) {
    throw new Error("The server did not say how the statement ended.")
  }
  return shown
}

/** Says that only the first result of a procedure is shown, when it gave others. */
export function otherResults(results: readonly TextResult[]): Notice[] {
  const count = results.filter(({ columns }) => columns.length > 0).length
  if (count < 2) {
    return []
  }
  const message = `The statement gave ${count} results, and only the first one is shown.`
  return [{ severity: "NOTICE", code: "", message, detail: null, hint: null }]
}

/** Reads the rows of `SHOW WARNINGS`: a level, a number and a sentence. */
export function toNotices(rows: readonly Row[]): Notice[] {
  return rows.map(
    ([level, code, message]): Notice => ({
      severity: level === "Note" ? "NOTICE" : "WARNING",
      code: code ?? "",
      message: message ?? "",
      detail: null,
      hint: null,
    }),
  )
}

/** The result of a statement that is over. */
export function toResultSet(
  statement: Statement,
  results: readonly TextResult[],
  notices: readonly Notice[],
): ResultSet {
  const { columns, rows, affectedRows } = mainResult(results)
  const hasRows = columns.length > 0
  const count = hasRows ? rows.length : affectedRows
  return {
    fields: columns.map(toField),
    rows,
    command: commandOf(statement, count),
    rowCount: hasRows || countsRows(statement) ? count : null,
    notices,
  }
}

/** The result of a text without a statement. */
export const emptyResult: ResultSet = {
  fields: [],
  rows: [],
  command: "",
  rowCount: null,
  notices: [],
}
