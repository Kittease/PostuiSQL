import { ConnectionError, PgError, RefusedError } from "../core/errors.ts"

/** The exit codes of the command line, documented in `docs/spec.md`. */
export const exitCodes = {
  /** The command did what was asked. */
  ok: 0,
  /** A query failed, or something went wrong while running. */
  failure: 1,
  /** The command line itself is wrong. */
  usage: 2,
  /** The server cannot be reached or refused the credentials. */
  connection: 3,
  /** PostuiSQL refused to do it, for example a write without `--write`. */
  refused: 4,
} as const

/** One of the documented exit codes. */
export type ExitCode = (typeof exitCodes)[keyof typeof exitCodes]

/** What each exit code means, for the help and the guide. */
export const exitCodeMeanings: readonly (readonly [code: string, meaning: string])[] = [
  ["0", "The command succeeded"],
  ["1", "A query failed, or something went wrong while running"],
  ["2", "The command line is wrong"],
  ["3", "The server cannot be reached or refused the credentials"],
  ["4", "PostuiSQL refused to do it"],
]

/** An error a command reports on stderr as a plain sentence, with the exit code it ends with. */
export class CliError extends Error {
  readonly exitCode: ExitCode

  constructor(message: string, exitCode: ExitCode) {
    super(message)
    this.name = "CliError"
    this.exitCode = exitCode
  }
}

/** A mistake in the command line: exit code 2. */
export function usageError(message: string): CliError {
  return new CliError(message, exitCodes.usage)
}

/** The exit code a command ends with when it fails with this error. */
export function exitCodeOf(error: unknown): ExitCode {
  if (error instanceof CliError) {
    return error.exitCode
  }
  if (error instanceof RefusedError) {
    return exitCodes.refused
  }
  // Class 28 is a login the server refuses, such as a wrong password.
  const isLogin = error instanceof PgError && error.code.startsWith("28")
  return isLogin || error instanceof ConnectionError ? exitCodes.connection : exitCodes.failure
}
