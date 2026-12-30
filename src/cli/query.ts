// Runs one statement on the server of a profile and prints what it returns, for the commands that
// take SQL.
import {
  type Clock,
  type Connection,
  type Notice,
  PgError,
  type Portal,
  type PortalOptions,
  type Profile,
  RefusedError,
  type Row,
  type TypeDefinition,
} from "../core/index.ts"
import type { Column } from "../io/rows.ts"
import { bindNamedParameters, positionBeforeBinding } from "../sql/parameters.ts"
import { splitStatements } from "../sql/statements.ts"
import type { CommandContext } from "./context.ts"
import { CliError, exitCodes, usageError } from "./errors.ts"
import { withConnection } from "./profile.ts"
import type { Format, RowPrinter } from "./rows.ts"
import { closest } from "./suggest.ts"

/** How messages name what the user can change, which depends on where the statement comes from. */
export interface QueryWording {
  /** Why it can only read and what to do about it, after `The statement writes, and`. */
  readonly write: string
  /** What gives a parameter a value, such as `--param id`. */
  readonly param: (name: string) => string
  /** How to give a value to a parameter that has none, as a sentence. */
  readonly addParam: (name: string) => string
}

/** The wording of a command that takes `--param`. */
export function flagWording(write: string): QueryWording {
  return {
    write,
    param: (name) => `--param ${name}`,
    addParam: (name) => `Add --param ${name}=<value>.`,
  }
}

/** Where the result of a statement goes. */
export interface QueryOutput {
  readonly format: Format
  /** Starts the rows. */
  readonly rows: (columns: readonly Column[]) => RowPrinter
  /** Receives the notices, then the count of rows and the time. */
  readonly note: (line: string) => Promise<void>
  /** Measures the time. */
  readonly clock: Clock
}

/** A statement to run, and how. */
export interface QueryRequest {
  /** One statement, whose `:name` parameters are bound to `params`. */
  readonly sql: string
  /** The values, each as `name=value`. */
  readonly params: readonly string[]
  /** Prints at most this many rows. */
  readonly limit: number | undefined
  /** Lets the statement write. Without it, it runs in a read-only transaction. */
  readonly write: boolean
  readonly wording: QueryWording
}

/** What is sent to the server. */
interface Prepared {
  readonly sql: string
  /** The value of `$1`, `$2`... */
  readonly values: readonly string[]
  /** The parameter that each value belongs to. */
  readonly names: readonly string[]
}

/** The rows of the first page. The size of the next ones follows that of their values. */
const firstPage = 10
const largestPage = 10_000
/** A page holds about this many characters. */
const pageCharacters = 1024 * 1024

const readOnlyTransaction = "25006"

/**
 * Runs a statement and prints its rows on stdout as they come, a page at a time. Notices, the count
 * of rows and the time go to stderr. What is wrong in the request is told before connecting.
 *
 * With `write` the statement is committed as soon as it is over, and also when nobody reads the
 * output to its end: a write must not be undone without an error.
 */
export async function runQuery(
  context: CommandContext,
  profile: Profile,
  request: QueryRequest,
): Promise<void> {
  const prepared = prepare(request, profile)
  const { format, rows, note, services } = context
  await withConnection(context, profile, (connection) =>
    execute(connection, profile, request, prepared, { format, rows, note, clock: services.clock }),
  )
}

/** Does the same as `runQuery` on a connection that is already open. */
export async function runStatement(
  connection: Connection,
  profile: Profile,
  request: QueryRequest,
  output: QueryOutput,
): Promise<void> {
  await execute(connection, profile, request, prepare(request, profile), output)
}

async function execute(
  connection: Connection,
  profile: Profile,
  request: QueryRequest,
  prepared: Prepared,
  output: QueryOutput,
): Promise<void> {
  const { limit, write } = request
  const { types } = connection
  try {
    if (write) {
      // Not in a transaction of ours: VACUUM and some others refuse to run in one.
      await printResult(output, types, limit, (options) =>
        connection.openPortal(prepared.sql, prepared.values, options),
      )
    } else {
      await connection.transaction(
        (transaction) =>
          printResult(output, types, limit, (options) =>
            transaction.openPortal(prepared.sql, prepared.values, options),
          ),
        { readOnly: true },
      )
    }
  } catch (error) {
    throw explain(error, request, prepared, profile)
  }
}

/** Checks the statement and its values before anything is sent. */
function prepare(request: QueryRequest, profile: Profile): Prepared {
  const { sql, params, write, wording } = request
  if (write && profile.readOnly) {
    throw new CliError(
      `The profile "${profile.name}" is read-only, so --write is refused. Use another profile to write.`,
      exitCodes.refused,
    )
  }
  const statements = splitStatements(sql)
  if (statements.length === 0) {
    throw usageError("The SQL is empty. Give one statement to run.")
  }
  if (statements.length > 1) {
    throw usageError(
      `The SQL has ${statements.length} statements, and only one can run at a time. Run them one by one.`,
    )
  }
  if (statements[0]?.kind === "transaction") {
    throw new CliError(
      "Transaction commands are refused: each statement runs in a transaction of its own.",
      exitCodes.refused,
    )
  }
  const bound = bindNamedParameters(sql)
  if (bound.positional > 0) {
    throw usageError(
      `The SQL has the parameter $${bound.positional}, which cannot be given a value. Write it as :name. ${wording.addParam("name")}`,
    )
  }
  const given = readParams(params, bound.names)
  const missing = bound.names.filter((name) => !given.has(name))
  if (missing.length > 0) {
    const names = missing.map((name) => `:${name}`).join(", ")
    throw usageError(`The SQL needs a value for ${names}. ${wording.addParam(missing[0] ?? "")}`)
  }
  if (!write && statements.some((statement) => statement.writes)) {
    throw writeRefused("The statement writes", profile, wording)
  }
  return {
    sql: bound.sql,
    values: bound.names.map((name) => given.get(name) ?? ""),
    names: bound.names,
  }
}

function readParams(params: readonly string[], names: readonly string[]): Map<string, string> {
  const given = new Map<string, string>()
  for (const param of params) {
    const equals = param.indexOf("=")
    if (equals < 1) {
      throw usageError(`--param needs a name and a value, as name=value, not "${param}".`)
    }
    const name = param.slice(0, equals)
    if (given.has(name)) {
      throw usageError(`--param ${name} is given twice. Keep one of them.`)
    }
    if (!names.includes(name)) {
      const match = closest(name, names)
      const hint = match === undefined ? "" : ` Did you mean "${match}"?`
      throw usageError(`The SQL has no parameter :${name}.${hint}`)
    }
    given.set(name, param.slice(equals + 1))
  }
  return given
}

/** Prints the result of a statement that `open` starts. */
async function printResult(
  output: QueryOutput,
  types: readonly TypeDefinition[],
  limit: number | undefined,
  open: (options: PortalOptions) => Promise<Portal>,
): Promise<void> {
  const { clock } = output
  const start = clock.now()
  let noted = Promise.resolve()
  let summary: string
  try {
    const portal = await open({
      onNotice: (notice) => {
        noted = output.note(describeNotice(notice))
      },
    })
    summary = await printPortal(output, types, limit, portal)
  } finally {
    // Before an error, which is about what came after them.
    await noted
  }
  await output.note(`${summary} in ${duration(clock.now() - start)}`)
}

/** Prints the rows of a portal, closes it, and returns what it did in a few words. */
async function printPortal(
  output: QueryOutput,
  types: readonly TypeDefinition[],
  limit: number | undefined,
  portal: Portal,
): Promise<string> {
  const { fields } = portal
  const rows = output.rows(
    fields.map(({ name, typeOid }): Column => {
      const elementOid = elementOf(typeOid, types)
      return elementOid === undefined ? { name, typeOid } : { name, typeOid, elementOid }
    }),
  )
  let count = 0
  let isCut = false
  try {
    let left = limit ?? Number.POSITIVE_INFINITY
    let size = firstPage
    let isOver = false
    while (!isOver) {
      // The statement only runs with the first page, so even no rows at all need one.
      const page = await portal.fetch(Math.max(1, Math.min(size, left)))
      for (const row of page.rows) {
        if (left > 0) {
          await rows.row(row)
          count++
          left--
        }
      }
      isCut = !page.done && left === 0
      isOver = page.done || isCut
      size = nextPage(page.rows, size)
    }
  } finally {
    // A write is only committed now, and can still fail.
    await portal.close()
  }
  // Without columns there is nothing to show, but JSON must stay JSON.
  if (fields.length > 0 || output.format === "json") {
    await rows.end()
  }
  if (isCut) {
    return `${rowCount(count)} (stopped by --limit, there may be more)`
  }
  return describeCommand(portal.command ?? "", fields.length === 0 ? null : count)
}

/** Keeps the size of pages about the same, whatever the size of the rows. */
function nextPage(rows: readonly Row[], size: number): number {
  let characters = 0
  for (const row of rows) {
    for (const value of row) {
      characters += value === null ? 1 : value.length + 1
    }
  }
  const fitting = Math.floor((pageCharacters * rows.length) / Math.max(1, characters))
  // Rows may get wider all of a sudden, so the size grows step by step.
  return Math.max(1, Math.min(fitting, size * 4, largestPage))
}

/** The type of the elements, for an array of a type of the database. */
function elementOf(typeOid: number, types: readonly TypeDefinition[]): number | undefined {
  const type = types.find((candidate) => candidate.arrayOid === typeOid)
  if (type === undefined || typeOid === 0) {
    return undefined
  }
  if (type.kind === "other") {
    // The writers only read arrays separated by commas.
    return (type.delimiter ?? ",") === "," ? type.oid : undefined
  }
  return type.kind === "domain" ? baseOf(type.baseOid, types) : type.oid
}

/** The type under a domain, which can be based on another domain. */
function baseOf(oid: number, types: readonly TypeDefinition[]): number {
  const type = types.find((candidate) => candidate.oid === oid)
  return type?.kind === "domain" ? baseOf(type.baseOid, types) : oid
}

function rowCount(count: number): string {
  return count === 1 ? "1 row" : `${count} rows`
}

/**
 * Says what a statement did: `3 rows`, `INSERT: 1 row`, `CREATE TABLE`.
 *
 * @param printed how many rows it returned, or null when it returns none.
 */
function describeCommand(tag: string, printed: number | null): string {
  // `UPDATE 3`, but `INSERT 0 3`: only the last number counts.
  const name = tag.replace(/[ \d]+$/, "")
  const changed = / (\d+)$/.exec(tag)?.[1]
  const count = printed ?? (changed === undefined ? null : Number(changed))
  if (count === null) {
    return name === "" ? "Done" : name
  }
  return name === "" || name === "SELECT" ? rowCount(count) : `${name}: ${rowCount(count)}`
}

function duration(ms: number): string {
  return ms < 10_000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`
}

function describeNotice({ severity, message, detail, hint }: Notice): string {
  return withDetails(`${severity.toLowerCase()}: ${message}`, [
    ["detail", detail],
    ["hint", hint],
  ])
}

/** Adds a line for each thing that is known. */
function withDetails(message: string, details: readonly [string, string | null][]): string {
  const lines = [message]
  for (const [name, text] of details) {
    if (text !== null) {
      lines.push(`${name}: ${text}`)
    }
  }
  return lines.join("\n")
}

function writeRefused(reason: string, profile: Profile, wording: QueryWording): CliError {
  const advice = profile.readOnly ? `the profile "${profile.name}" is read-only.` : wording.write
  return new CliError(`${reason}, and ${advice}`, exitCodes.refused)
}

/** Says an error in the terms of the command line: its flags, and the SQL as it was written. */
function explain(
  error: unknown,
  { sql, write, wording }: QueryRequest,
  { names }: Prepared,
  profile: Profile,
): unknown {
  if (error instanceof RefusedError) {
    const [, number, reason] = /^\$(\d+): (.*)$/s.exec(error.message) ?? []
    const name = number === undefined ? undefined : names[Number(number) - 1]
    return name === undefined ? error : usageError(`${wording.param(name)}: ${reason}`)
  }
  if (!(error instanceof PgError)) {
    return error
  }
  if (error.code === readOnlyTransaction && !write) {
    return writeRefused(`The server refused to write (${error.message})`, profile, wording)
  }
  const position = error.position === null ? null : positionBeforeBinding(sql, error.position)
  return new CliError(
    withDetails(error.message, [
      ["code", error.code],
      ["position", position === null ? null : describePosition(sql, position)],
      ["detail", error.detail],
      ["hint", error.hint],
      ["context", error.where],
    ]),
    exitCodes.failure,
  )
}

/** @param position in characters, counted from 1. */
function describePosition(sql: string, position: number): string {
  const before = [...sql].slice(0, position - 1)
  const line = before.filter((character) => character === "\n").length + 1
  const column = before.length - before.lastIndexOf("\n")
  return `${position} (line ${line}, column ${column})`
}
