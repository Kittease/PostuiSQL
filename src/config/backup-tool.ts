// Finds the program that makes a backup, and runs it. An engine says which one it needs, and with which
// arguments and variables. "The tool", in the section "Backups" of `docs/spec.md`, has the rules.
import { readdirSync } from "node:fs"
import { basename, dirname, resolve } from "node:path"
import { cancelledError, isCancelled } from "../core/errors.ts"
import { visible, visibleLines } from "../core/visible.ts"
import { findPrograms, startApart } from "./programs.ts"

/** The program that an engine needs. */
export interface WantedTool {
  /** Such as `pg_dump`. */
  readonly name: string
  /**
   * Where it usually is, besides `PATH`, on every system: whole paths, which can have one `*`. Those
   * that are not there are passed over. Of the folders that a `*` gives, the latest version is first.
   */
  readonly folders: readonly string[]
  /** What it receives when it is asked for its version, besides `PATH`. Nothing when absent. */
  readonly variables?: Readonly<Record<string, string>>
  /** The version in what `--version` prints. Null when it is another program of the same name. */
  readonly readVersion: (printed: string) => string | null
  /** Whether this version can back up the database. */
  readonly isRecent: (version: string) => boolean
  /** What to install when there is none, as a sentence. */
  readonly advice: string
}

/** A program that can make the backup. */
export interface FoundTool {
  /** Its whole path. */
  readonly path: string
  readonly version: string
}

/** One run of a program. */
export interface ToolRun {
  /** Its whole path. */
  readonly program: string
  /** Never with the password: everybody can list them. */
  readonly args: readonly string[]
  /** Its whole environment, besides `PATH` and the password. */
  readonly variables: Readonly<Record<string, string>>
  /** The password, and the variable that gives it. Null without one. */
  readonly password: { readonly variable: string; readonly value: string } | null
  /** Where it runs. */
  readonly folder: string
  /** Aborting it stops the program. */
  readonly signal?: AbortSignal | undefined
  /** Stops the program when it runs for longer. Without it, there is no limit. */
  readonly limitMs?: number | undefined
  /** Receives what it writes on its standard output, which is dropped without this. */
  readonly onOutput?: ((chunk: Buffer) => void) | undefined
}

/**
 * How often we wake up while the program runs. With scriptc 0.6.0 on macOS, the native program can miss
 * the end of a child, and then sleeps until its next timer.
 */
const wakeMs = 50

/** How long a program has to end by itself when it is stopped. */
const endLimitMs = 2000

/** How long the last lines of a program that ended can take to arrive. */
const lastLinesMs = 1000

/** How long a program has to tell its version. It only catches one that hangs. */
const versionLimitMs = 60_000

/** How much of what a program says is kept: its end, which has the error. */
const keptBytes = 16 * 1024

/**
 * Finds the first program that is recent enough: in `PATH`, then in the usual folders. Rejects with an
 * error that says what to install, or as cancelled.
 *
 * @param given the path of the program to use, or its name in `PATH`. Null to look for it.
 */
export async function findTool(
  wanted: WantedTool,
  given: string | null,
  signal?: AbortSignal,
): Promise<FoundTool> {
  const { name, readVersion, isRecent, advice } = wanted
  // Why the first one that we passed over cannot be used.
  let problem: string | null = null
  for (const path of candidates(wanted, given)) {
    let version: string | null
    try {
      version = readVersion(await versionOf(path, wanted.variables ?? {}, signal))
    } catch (error) {
      if (isCancelled(error) || !(error instanceof Error)) {
        throw error
      }
      problem ??= error.message
      continue
    }
    if (version !== null && isRecent(version)) {
      return { path, version }
    }
    problem ??=
      version === null
        ? `${visible(path)} is not the ${name} that this database needs.`
        : `${visible(path)} has the version ${visible(version)}, which is too old for this database.`
  }
  throw new Error(`${problem ?? `${visible(given ?? name)} was not found.`} ${advice}`)
}

function candidates({ name, folders }: WantedTool, given: string | null): readonly string[] {
  if (given === null) {
    return findPrograms(name, folders.flatMap(foldersOf))
  }
  // The current folder only counts when the path says so, as in a shell.
  return /[\\/]/.test(given) ? [resolve(given)] : findPrograms(given, [])
}

/** What a program prints for `--version`. */
async function versionOf(
  program: string,
  variables: Readonly<Record<string, string>>,
  signal: AbortSignal | undefined,
): Promise<string> {
  const printed: Buffer[] = []
  await runBackupTool({
    program,
    args: ["--version"],
    variables,
    password: null,
    folder: dirname(program),
    signal,
    limitMs: versionLimitMs,
    onOutput: (chunk) => {
      printed.push(chunk)
    },
  })
  return Buffer.concat(printed).toString("utf8").trim()
}

/** The folders that a path with a `*` means, the latest version first. */
function foldersOf(pattern: string): readonly string[] {
  const star = pattern.indexOf("*")
  if (star === -1) {
    return [pattern]
  }
  const start = pattern.slice(0, star).search(/[^\\/]*$/)
  const length = pattern.slice(star).search(/[\\/]|$/)
  const parent = pattern.slice(0, start)
  const before = pattern.slice(start, star)
  const after = pattern.slice(star + 1, star + length)
  let names: string[]
  try {
    names = readdirSync(parent)
  } catch {
    return []
  }
  return names
    .filter((name) => name.startsWith(before) && name.endsWith(after))
    .sort((a, b) => compareVersions(b, a))
    .map((name) => parent + name + pattern.slice(star + length))
}

/** Compares the numbers in two names, the first ones first: `9.6` is before `18`. */
function compareVersions(a: string, b: string): number {
  const [left, right] = [a, b].map((name) => name.match(/\d+/g) ?? [])
  for (let index = 0; ; index++) {
    const [one, other] = [left?.[index], right?.[index]]
    if (one === undefined || other === undefined) {
      return (one === undefined ? 0 : 1) - (other === undefined ? 0 : 1)
    }
    if (Number(one) !== Number(other)) {
      return Number(one) - Number(other)
    }
  }
}

/**
 * Runs a program to its end, and resolves with what it said on its standard error. Rejects when it
 * fails, with its own sentence before ours, and as cancelled when `signal` aborts. In every case, the
 * program is gone.
 *
 * The password is taken out of what the program says.
 */
export function runBackupTool(run: ToolRun): Promise<string> {
  const { program, args, variables, password, folder, signal, limitMs, onOutput } = run
  const name = visible(basename(program))
  return new Promise((done, fail) => {
    if (signal?.aborted === true) {
      fail(cancelledError())
      return
    }
    // The error of Node for such a variable has its value.
    if (password?.value.includes("\0") === true) {
      fail(new Error(`The password has a character that ${name} cannot receive.`))
      return
    }
    const environment: Record<string, string> = { ...variables }
    if (process.env.PATH !== undefined) {
      environment.PATH = process.env.PATH
    }
    if (password !== null) {
      environment[password.variable] = password.value
    }
    const notStarted = () => new Error(`${visible(program)} could not be started.`)
    let child: ReturnType<typeof startApart>
    try {
      child = startApart(program, [...args], environment, folder)
    } catch {
      // Not its own error, which can have a variable in it.
      fail(notStarted())
      return
    }

    let heard: Buffer = Buffer.alloc(0)
    /** Why we stopped it. */
    let stopped: Error | null = null
    let isGone = false
    let isSettled = false
    let killer: NodeJS.Timeout | undefined
    let lastLines: NodeJS.Timeout | undefined
    const waker = setInterval(() => {}, wakeMs)

    const stop = (reason: Error) => {
      if (stopped !== null) {
        return
      }
      stopped = reason
      if (isGone) {
        settle(() => reason)
      } else {
        child.kill()
        killer = setTimeout(() => child.kill("SIGKILL"), endLimitMs)
      }
    }
    const abort = () => stop(cancelledError())
    const limit =
      limitMs === undefined
        ? undefined
        : setTimeout(() => stop(new Error(`${name} did not end in time.`)), limitMs)
    signal?.addEventListener("abort", abort)

    const settle = (failure: (said: string) => Error | null) => {
      if (isSettled) {
        return
      }
      isSettled = true
      isGone = true
      clearInterval(waker)
      clearTimeout(killer)
      clearTimeout(lastLines)
      clearTimeout(limit)
      signal?.removeEventListener("abort", abort)
      // What the program started can still hold them, and we would not end before it does.
      child.stdout?.destroy()
      child.stderr?.destroy()
      const said = readable(heard, password?.value ?? "")
      const error = stopped ?? failure(said)
      if (error === null) {
        done(said)
      } else {
        fail(error)
      }
    }
    const failureOf = (status: number | null) => (said: string) => {
      if (status === 0) {
        return null
      }
      const end = status === null ? "was stopped before its end" : `failed with the code ${status}`
      return new Error(`${said === "" ? "" : `${said}\n`}${name} ${end}.`)
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stopped === null) {
        onOutput?.(chunk)
      }
    })
    child.stderr?.on("data", (chunk: Buffer) => {
      heard = Buffer.concat([heard, chunk])
      heard = heard.subarray(Math.max(0, heard.length - keptBytes))
    })
    child.on("exit", (status: number | null) => {
      isGone = true
      clearTimeout(killer)
      // Its output has an end, and `close` comes after it: less would be a part of the backup.
      if (stopped === null && status === 0 && onOutput !== undefined) {
        return
      }
      // A program that it started can keep the pipes open after it. This timer also wakes us up.
      lastLines = setTimeout(() => settle(failureOf(status)), lastLinesMs)
    })
    child.on("close", (status: number | null) => settle(failureOf(status)))
    child.on("error", () => {
      // Also when a signal could not be sent: `exit` then follows.
      if (child.pid === undefined) {
        settle(notStarted)
      }
    })
  })
}

/** What a program said, without the password, and without what could move the cursor. */
function readable(heard: Buffer, password: string): string {
  const text = heard.toString("utf8")
  // The first line can be cut, in the middle of the password for example.
  const isCut = heard.length === keptBytes
  const end = text.indexOf("\n") + 1
  const whole = isCut ? text.slice(end === 0 ? text.length : end) : text
  const safe = password === "" ? whole : whole.replaceAll(password, "***")
  return visibleLines(safe.trim())
}
