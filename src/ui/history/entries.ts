// The history of a profile as it is written: one JSON object on each line, the newest last.
import { createHash } from "node:crypto"
import { type Dialect, type ScopedRef, visible } from "../../core/index.ts"
import { type Token, tokenize } from "../../sql/tokenizer.ts"

/** How a statement ended. */
export type HistoryOutcome = "done" | "failed" | "cancelled"

/** A statement that was run. */
export interface HistoryEntry {
  /** When it started, in milliseconds since 1970. */
  readonly at: number
  readonly durationMs: number
  readonly outcome: HistoryOutcome
  /**
   * The command tag, such as `UPDATE 3`, or the message of the error. Empty when cancelled, and when
   * the message quotes the value of a parameter.
   */
  readonly detail: string
  /** The statement as the user wrote it. */
  readonly sql: string
}

/** How much a history holds. */
export interface HistoryLimits {
  readonly statements: number
  /** The characters of all the statements together. */
  readonly characters: number
}

/** What is kept of each profile. */
export const historyLimits: HistoryLimits = { statements: 1000, characters: 1_000_000 }

/** A longer statement is not recorded: it would push too many others out. */
export const longestStatement = 100_000

/** The line of the file for a statement. */
export function writeEntry(entry: HistoryEntry): string {
  return `${JSON.stringify(entry)}\n`
}

type JsonObject = Record<string, unknown>

function readEntry(line: string): HistoryEntry | null {
  let content: unknown
  try {
    content = JSON.parse(line)
  } catch {
    return null
  }
  if (typeof content !== "object" || content === null || Array.isArray(content)) {
    return null
  }
  const { at, durationMs, outcome, detail, sql } = content as JsonObject
  if (typeof at !== "number" || typeof durationMs !== "number" || typeof sql !== "string") {
    return null
  }
  if (outcome !== "done" && outcome !== "failed" && outcome !== "cancelled") {
    return null
  }
  return { at, durationMs, outcome, detail: typeof detail === "string" ? detail : "", sql }
}

/** Reads a file. A damaged line, such as one cut by a crash, is left out. */
export function readEntries(text: string): readonly HistoryEntry[] {
  const entries: HistoryEntry[] = []
  for (const line of text.split("\n")) {
    const entry = line === "" ? null : readEntry(line)
    if (entry !== null) {
      entries.push(entry)
    }
  }
  return entries
}

/** A statement on one line. Two runs of the same statement have the same one. */
export function lineOf({ sql }: HistoryEntry): string {
  return visible(sql.replace(/\s+/g, " ").trim())
}

/** The newest statements that fit in the limits, in the same order. */
export function newestEntries(
  entries: readonly HistoryEntry[],
  { statements, characters }: HistoryLimits,
): readonly HistoryEntry[] {
  let first = entries.length
  let left = characters
  while (first > 0 && entries.length - first < statements) {
    left -= entries[first - 1]?.sql.length ?? 0
    if (left < 0) {
      break
    }
    first--
  }
  return entries.slice(first)
}

/**
 * The name of the file of a profile. The hash tells apart what the readable part cannot: the same
 * name in two repositories, or in capitals on a disk that ignores them.
 *
 * @param repository the `.postuisql` directory of the repository, or null outside of one.
 */
export function historyFileName({ scope, name }: ScopedRef, repository: string | null): string {
  const owner = scope === "user" ? "user" : `repo:${repository ?? ""}`
  const hash = createHash("sha256").update(`${owner}/${name}`).digest("hex").slice(0, 16)
  const readable = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 40)
  return `${readable}-${hash}.jsonl`
}

/** A password in a connection string, or in the SQL of a function body. */
const passwordInString = /passw(?:or)?d\s*[=']|:\/\/[^\s/@]*:[^\s@]*@/i

function isSpace({ kind }: Token): boolean {
  return kind === "whitespace" || kind === "line-comment" || kind === "block-comment"
}

/**
 * Whether a statement seems to hold a password, as `ALTER ROLE ada PASSWORD '...'` does. It must
 * then not be written to the disk. A password that nothing names, as in `VALUES ('...')`, is not
 * found.
 */
export function hasPassword(sql: string, dialect: Dialect): boolean {
  // The last two words or symbols, without operators: in `password = '...'` the name still counts.
  let word = ""
  let previous = ""
  for (const token of tokenize(sql, dialect)) {
    if (isSpace(token)) {
      continue
    }
    const { kind, text } = token
    if (kind === "string") {
      if (dialect.words.precedesPassword(word, previous) || passwordInString.test(text)) {
        return true
      }
      word = ""
      previous = ""
    } else if (kind !== "operator") {
      previous = word
      word = text
    }
  }
  return false
}
