// How much of the machine our scripts and tests may use, when several checkouts share it. Without
// these environment variables nothing is limited, as for a developer alone and in CI:
//
// POSTUISQL_JOBS=<n>          at most n test files, or workers of a pool of ours, at the same time
// POSTUISQL_SLOTS=<n>         at most n compiles at the same time, for every checkout together
// POSTUISQL_SLOTS_DIR=<dir>   where the checkouts queue for them, by default in the temporary directory
//
// One queue there needs no variable: the one for the test servers of MySQL and MariaDB.
import { tmpdir } from "node:os"
import { isAbsolute, join } from "node:path"

type Environment = Readonly<Record<string, string | undefined>>

/** The machine-wide queue for compiles. */
export interface Queue {
  /** How many can compile at the same time. */
  readonly slots: number
  /** The directory that every checkout uses. */
  readonly directory: string
}

function readCount(env: Environment, name: string): number | null {
  const value = env[name]
  if (value === undefined || value === "") {
    return null
  }
  if (!/^[1-9]\d{0,5}$/.test(value)) {
    throw new Error(`${name} is "${value}". Give a whole number from 1, or unset it.`)
  }
  return Number(value)
}

/** How many jobs `POSTUISQL_JOBS` allows at the same time, or null when it sets no limit. */
export function readJobs(env: Environment = process.env): number | null {
  return readCount(env, "POSTUISQL_JOBS")
}

function readDirectory(env: Environment): string {
  const directory = env.POSTUISQL_SLOTS_DIR || join(tmpdir(), "postuisql-slots")
  if (!isAbsolute(directory)) {
    // Each checkout would have a queue of its own.
    throw new Error(`POSTUISQL_SLOTS_DIR is "${directory}". Give an absolute path.`)
  }
  return directory
}

/** The queue that `POSTUISQL_SLOTS` asks for, or null when compiles do not wait for each other. */
export function readQueue(env: Environment = process.env): Queue | null {
  const slots = readCount(env, "POSTUISQL_SLOTS")
  return slots === null ? null : { slots, directory: readDirectory(env) }
}

/**
 * The queue for the servers of `login-servers.ts`, which one run has at a time. It is always there,
 * because those of two runs do not fit in the memory that Docker has on most machines.
 */
export function loginServersQueue(env: Environment = process.env): Queue {
  return { slots: 1, directory: join(readDirectory(env), "login-servers") }
}

/** The longest delay of a timer: 24 days. */
const longestMs = 2 ** 31 - 1

/**
 * The time limit of a build started by a test: `ms`, or none in practice when builds queue, because
 * the wait for a slot has no limit. `scriptc.ts` then limits the compile itself, from its slot on.
 */
export function buildLimit(ms: number, env: Environment = process.env): number {
  return readQueue(env) === null ? ms : longestMs
}

/** The arguments that make Node run the test files that match `patterns`. */
export function testArguments(
  patterns: readonly string[],
  env: Environment = process.env,
): string[] {
  const jobs = readJobs(env)
  return ["--test", ...(jobs === null ? [] : [`--test-concurrency=${jobs}`]), ...patterns]
}
