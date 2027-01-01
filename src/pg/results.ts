import { PgError, RefusedError } from "../core/errors.ts"
import type { Field, Notice, ResultSet, Row } from "../core/result.ts"
import type { BackendMessage, ReportFields } from "./protocol/messages.ts"

/** What the user reads when a statement needs COPY data to travel. */
export const copyRefusal = "COPY to or from the client is not supported yet."

/** Builds the results of a request from the messages that answer it. */
export class ResultCollector {
  readonly #results: ResultSet[] = []
  #fields: readonly Field[] = []
  #rows: Row[] = []
  #notices: Notice[] = []
  #error: PgError | RefusedError | null = null
  /** How many results came before a COPY that needs the client, or null without one. */
  #beforeCopy: number | null = null

  /** Takes the next message. Those that say nothing about a result are ignored. */
  add(message: BackendMessage): void {
    switch (message.type) {
      case "rowDescription":
        this.#fields = message.fields
        break
      case "dataRow":
        this.#rows.push(message.row)
        break
      case "noticeResponse":
        this.#notices.push(toNotice(message.fields))
        break
      case "commandComplete":
        this.#endStatement(message.command)
        break
      case "emptyQueryResponse":
        this.#endStatement("")
        break
      case "copyInResponse":
      case "copyOutResponse":
        this.#beforeCopy ??= this.#results.length
        break
      case "errorResponse":
        this.#error ??= toPgError(message.fields)
        break
      default:
        break
    }
  }

  /** Makes the request fail for a reason of ours. The server ends it without an error. */
  refuse(error: RefusedError): void {
    this.#error ??= error
  }

  /**
   * Gives the rows received since the last call, for a request with one statement. Nothing of
   * them is kept, nor of the notices that came with them.
   */
  takeRows(): readonly Row[] {
    const rows = this.#results[0]?.rows ?? this.#rows
    this.#results.length = 0
    this.#rows = []
    this.#notices = []
    return rows
  }

  /** Returns one result for each statement, or throws the first error. */
  finish(): readonly ResultSet[] {
    if (this.#beforeCopy !== null) {
      // An error undoes what follows a COPY. It is not reported: a COPY that waits for data always
      // ends with one, and its code would pass for a cancelled statement.
      const ranMore = this.#error === null && this.#results.length > this.#beforeCopy + 1
      throw new RefusedError(
        ranMore ? `${copyRefusal} The statements after it did run.` : copyRefusal,
      )
    }
    if (this.#error !== null) {
      throw this.#error
    }
    return this.#results
  }

  #endStatement(command: string): void {
    this.#results.push({
      fields: this.#fields,
      rows: this.#rows,
      command,
      rowCount: countOf(command),
      notices: this.#notices,
    })
    this.#fields = []
    this.#rows = []
    this.#notices = []
  }
}

/** The count at the end of a command tag, such as the 5 of `INSERT 0 5`. */
export function countOf(command: string): number | null {
  const count = / (\d+)$/.exec(command)?.[1]
  return count === undefined ? null : Number(count)
}

/** The error the server reported. */
export function toPgError(fields: ReportFields): PgError {
  return new PgError({
    severity: fields.severity,
    code: fields.code,
    message: fields.message,
    detail: fields.detail,
    hint: fields.hint,
    position: fields.position,
    internalPosition: fields.internalPosition,
    internalQuery: fields.internalQuery,
    where: fields.where,
    schema: fields.schema,
    table: fields.table,
    column: fields.column,
    dataType: fields.dataType,
    constraint: fields.constraint,
    file: fields.file,
    line: fields.line,
    routine: fields.routine,
  })
}

/** The same error, for a statement that has `characters` in front of it in the text of the user. */
export function movedBy(error: PgError, characters: number): PgError {
  return placedAt(error, error.position === null ? null : error.position + characters)
}

/** The same error, at this position in the text, or nowhere in it. */
export function placedAt(error: PgError, position: number | null): PgError {
  return new PgError({
    severity: error.severity,
    code: error.code,
    message: error.message,
    detail: error.detail,
    hint: error.hint,
    position,
    internalPosition: error.internalPosition,
    internalQuery: error.internalQuery,
    where: error.where,
    schema: error.schema,
    table: error.table,
    column: error.column,
    dataType: error.dataType,
    constraint: error.constraint,
    file: error.file,
    line: error.line,
    routine: error.routine,
  })
}

/** What the server said beside the results. */
export function toNotice(fields: ReportFields): Notice {
  const { severity, code, message, detail, hint } = fields
  return { severity, code, message, detail, hint }
}
