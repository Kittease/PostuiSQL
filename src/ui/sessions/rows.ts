// The words and the columns of the list of sessions. Nothing here draws.
import { truncate, widthOf } from "tui"
import { type ServerSession, visible } from "../../core/index.ts"
import { writeAge } from "../history/draw.ts"
import type { SessionRow } from "./sessions.state.ts"

/** What takes the place of a statement that must not be shown. */
export const secretStatement = "(hidden: it seems to hold a password)"

/** From how many columns on the list has the database, then the application. */
const columnsForDatabase = 65
const columnsForApplication = 100

/** Enough for the widest screen: a statement can be much longer. */
const statementColumns = 400

/** Writes a duration in its largest unit: `12 s`, `6 min`, `3 h`, `2 d`. */
export function writeSeconds(seconds: number): string {
  return seconds < 60 ? `${seconds} s` : writeAge(seconds * 1000).replace(" ago", "")
}

/** What a session is doing, in words: `waits for 8151`, `in transaction`. */
export function writeState({ state, blockedBy }: ServerSession): string {
  if (state !== "waiting") {
    return state.replace("-", " ")
  }
  const [first] = blockedBy
  if (first === undefined) {
    return "waits for a lock"
  }
  return `waits for ${first}${blockedBy.length === 1 ? "" : ` +${blockedBy.length - 1}`}`
}

/** What a program calls itself, with a mark for the session that the user works in. */
export function writeApplication({ id, application }: ServerSession, own: number | null): string {
  const name = visible(application ?? "")
  return id === own ? `${name} (you)`.trimStart() : name
}

/** The statement on one line, or what is said in its place. */
function writeStatement({ session, sql }: SessionRow): string {
  if (sql === null) {
    return session.statement === null ? "" : secretStatement
  }
  const line = sql
    .slice(0, 2 * statementColumns)
    .replace(/\s+/g, " ")
    .trim()
  return truncate(visible(line), statementColumns)
}

/** A column of the list. */
interface Column {
  readonly title: string
  readonly cells: readonly string[]
  /** The widest that it can be. */
  readonly most: number
  /** The spaces after it. */
  readonly gap: number
}

/** The rows of the list as text, with the titles of their columns. */
export interface LaidRows {
  readonly header: string
  readonly labels: readonly string[]
}

/** Cuts or completes a text to a width. Durations are on the right of their column. */
function fit(text: string, width: number, toRight: boolean): string {
  const cut = truncate(text, width)
  const spaces = " ".repeat(Math.max(0, width - widthOf(cut)))
  return toRight ? spaces + cut : cut + spaces
}

/**
 * Lays out sessions in columns, which only are as wide as they need.
 *
 * @param columns how many there are for a row.
 * @param own the number of the session that the user works in.
 */
export function layRows(
  rows: readonly SessionRow[],
  columns: number,
  own: number | null,
): LaidRows {
  const isWide = columns >= columnsForApplication
  const extra = isWide ? 1 : 0
  const cellsOf = (write: (session: ServerSession) => string) =>
    rows.map(({ session }) => write(session))
  const shown: Column[] = [
    { title: "id", cells: cellsOf(({ id }) => String(id)), most: 20, gap: 2 + extra },
    {
      title: "user",
      cells: cellsOf(({ user }) => visible(user ?? "")),
      most: isWide ? 16 : 10,
      gap: 2 + extra,
    },
  ]
  if (columns >= columnsForDatabase) {
    shown.push({
      title: "database",
      cells: cellsOf(({ database }) => visible(database ?? "")),
      most: isWide ? 16 : 10,
      gap: 1 + 2 * extra,
    })
  }
  if (isWide) {
    const cells = cellsOf((session) => writeApplication(session, own))
    shown.push({ title: "application", cells, most: 24, gap: 3 })
  }
  shown.push(
    { title: "state", cells: cellsOf(writeState), most: 24, gap: 1 + extra },
    {
      title: "for",
      cells: cellsOf(({ stateSeconds }) =>
        stateSeconds === null ? "" : writeSeconds(stateSeconds),
      ),
      most: 6,
      gap: 2,
    },
  )
  let header = ""
  const labels = rows.map(() => "")
  for (const { title, cells, most, gap } of shown) {
    const widest = cells.reduce((width, cell) => Math.max(width, widthOf(cell)), widthOf(title))
    const width = Math.min(most, widest)
    const toRight = title === "for"
    const after = " ".repeat(gap)
    header += fit(title, width, toRight) + after
    for (const [index, cell] of cells.entries()) {
      labels[index] = (labels[index] ?? "") + fit(cell, width, toRight) + after
    }
  }
  return {
    header: `${header}statement`,
    labels: rows.map((row, index) => ((labels[index] ?? "") + writeStatement(row)).trimEnd()),
  }
}

/** When a session started, in milliseconds since 1970, or null when nobody tells. */
function startOf({ startedAt }: ServerSession): number | null {
  const written = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)/.exec(startedAt ?? "")
  return written === null ? null : Date.parse(`${written[1] ?? ""}T${written[2] ?? ""}Z`)
}

/** What there is to say about a session besides its statement, the most useful first. */
export function describeSession(
  session: ServerSession,
  now: number,
  own: number | null,
  isWide: boolean,
): readonly string[] {
  const { origin, client, state, blockedBy, transactionSeconds, statement } = session
  const isProgram = origin === "client"
  const name = writeApplication(session, own) || (isProgram ? "a program" : "the server")
  const parts = [client === null ? name : `${name} from ${visible(client)}`]
  const start = startOf(session)
  if (start !== null) {
    parts.push(`${isProgram ? "connected" : "started"} ${writeAge(now - start)}`)
  }
  if (transactionSeconds !== null) {
    parts.push(`transaction ${isWide ? "open " : ""}for ${writeSeconds(transactionSeconds)}`)
  }
  if (state === "waiting") {
    const holders = `${blockedBy.join(", ")} ${blockedBy.length === 1 ? "holds" : "hold"}`
    parts.push(`waits for a lock${blockedBy.length === 0 ? "" : ` that ${holders}`}`)
  } else if (state === "hidden") {
    parts.push("what it does is hidden")
  } else if (state !== "running" && (isProgram || statement !== null)) {
    // MySQL and MariaDB do not tell what it ran last.
    parts.push(`runs nothing${statement === null ? "" : ", and ran this last"}`)
  }
  return parts
}
