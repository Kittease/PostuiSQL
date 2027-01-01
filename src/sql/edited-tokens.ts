// The tokens of a text that is being edited. Reading a long text takes longer than a frame, so only
// what an edit changed is read again.
import type { Dialect } from "../core/dialect.ts"
import {
  hasLastingEffects,
  lastSpaceBefore,
  readTokens,
  type Token,
  tokenAfter,
  tokenize,
  wordBefore,
} from "./tokenizer.ts"

/** The offset of each line in the text they make together. */
function startsOf(lines: readonly string[]): number[] {
  const starts: number[] = []
  let offset = 0
  for (const line of lines) {
    starts.push(offset)
    offset += line.length + 1
  }
  return starts
}

/** Keeps the tokens of one text at a time, and follows its edits. */
export class EditedTokens {
  readonly #dialect: Dialect
  #lines: readonly string[] = []
  #starts: readonly number[] = []
  #tokens: Token[] = []
  /** Whether the text has to be read from its start: see `hasLastingEffects`. */
  #isWhole = false

  constructor(dialect: Dialect) {
    this.#dialect = dialect
  }

  /**
   * The tokens of the text that `lines` make: those `tokenize` gives. Nothing is read when `lines`
   * is the array of the last call. The tokens are only valid until the next call, which moves them.
   */
  read(lines: readonly string[]): readonly Token[] {
    if (lines !== this.#lines) {
      this.#update(lines)
    }
    return this.#tokens
  }

  /** The offset of a line in the text that was read last. */
  startOf(line: number): number {
    return this.#starts[line] ?? 0
  }

  #update(lines: readonly string[]): void {
    const old = this.#lines
    const tokens = this.#tokens
    const starts = startsOf(lines)
    const sql = lines.join("\n")
    const wasWhole = this.#isWhole
    this.#isWhole = hasLastingEffects(sql, this.#dialect)
    if (this.#isWhole || wasWhole) {
      this.#tokens = tokenize(sql, this.#dialect)
      this.#lines = lines
      this.#starts = starts
      return
    }
    const shortest = Math.min(old.length, lines.length)
    let first = 0
    while (first < shortest && lines[first] === old[first]) {
      first++
    }
    let same = 0
    while (same < shortest - first && lines.at(-1 - same) === old.at(-1 - same)) {
      same++
    }

    // What is before the space stays. What is after the changed lines does too, once a token starts
    // at the same place as before and after the same word.
    const space = first === 0 ? -1 : lastSpaceBefore(tokens, this.startOf(first) || Infinity)
    const kept = Math.max(0, space)
    const tail = same === 0 ? Infinity : (starts[lines.length - same] ?? 0)
    const moved = same === 0 ? 0 : tail - this.startOf(old.length - same)
    let next = same === 0 ? tokens.length : tokenAfter(tokens, tail - moved)
    let isFound = false
    const isKnown = (start: number, before: string) => {
      if (start < tail) {
        return false
      }
      while (next < tokens.length && (tokens[next]?.start ?? 0) < start - moved) {
        next++
      }
      isFound = tokens[next]?.start === start - moved && wordBefore(tokens, next) === before
      return isFound
    }
    const from = space === -1 ? 0 : (tokens[space]?.start ?? 0)
    const before = wordBefore(tokens, kept) ?? ""
    const read = readTokens(sql, from, before, isKnown, this.#dialect)

    const after = isFound ? tokens.slice(next) : []
    if (moved !== 0) {
      for (const token of after) {
        token.start += moved
        token.end += moved
      }
    }
    this.#tokens = tokens.slice(0, kept).concat(read, after)
    this.#lines = lines
    this.#starts = starts
  }
}
