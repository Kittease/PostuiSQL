import type { Commands } from "./registry.ts"

/** A line can be recalled on another connection. */
export const shared = true

/** The names that Tab goes through, and the one shown. */
interface Completion {
  readonly names: readonly string[]
  readonly index: number
}

/** The line being typed. */
export interface TypedLine {
  /** Without the colon. */
  text: string
  /** Where the cursor is in the text, as a string index. */
  cursor: number
  /** Set while Tab goes through names, until something else changes the text. */
  completion: Completion | null
  /** The index of the command recalled. It is the length of the history when there is none. */
  recalled: number
  /** What was typed before recalling a command. */
  draft: string
  /** The only commands that can be typed, or null for those of the app. */
  readonly commands: Commands | null
}

/** The command line, in the state of the app. */
export interface CommandLineState {
  /** Null while the command line is closed. */
  typed: TypedLine | null
  /** The lines run since the app started, the oldest first. */
  history: readonly string[]
}

/** The command line when the app starts: closed, with nothing to recall. */
export function createCommandLineState(): CommandLineState {
  return { typed: null, history: [] }
}
