import { fileURLToPath } from "node:url"
import { type Queue, readQueue } from "./limits.ts"
import { type End, GivenUpError, run } from "./run.ts"
import { takeSlot } from "./slots.ts"

const launcher = fileURLToPath(import.meta.resolve("scriptc/launcher.mjs"))

/**
 * How long scriptc can run once it has its slot. It only catches a hang, which would keep the slot
 * and those who wait for the build for ever: on a busy machine, the app was seen to need more than
 * 300 s.
 */
const limitMs = 600_000

/**
 * With many checkouts, the programs that scriptc 0.6.0 leaves running for the next compile fill the
 * memory, and the slots do not count them. Neither variable is documented.
 *
 * - The type checker has up to 450 MB.
 * - The code generator has up to 1.3 GB, for 10 minutes, and there are as many as compiles ran at the
 *   same time, in each checkout.
 */
const withoutServers = { SCRIPTC_CHECKER_SERVER: "0", SCRIPTC_CODEGEN_SERVER: "0" }

async function start(program: readonly string[], options: Parameters<typeof run>[2]): Promise<End> {
  try {
    return await run(process.execPath, program, options)
  } catch (error) {
    if (error instanceof GivenUpError) {
      throw new Error(`scriptc ${error.message}`)
    }
    const reason = error instanceof Error ? error.message : error
    throw new Error(`Could not start scriptc: ${reason}. Run npm ci and try again.`)
  }
}

/**
 * Runs a compiler, a program of Node with its arguments, when the queue gives it a slot. Rejects when
 * it has not ended `limit` milliseconds later: the wait for the slot does not count.
 */
export async function compileInSlot(
  queue: Queue,
  program: readonly string[],
  stdio: "inherit" | "pipe",
  limit: number,
): Promise<End> {
  const giveBack = await takeSlot(queue)
  try {
    const env = { ...withoutServers, ...process.env }
    // The signals are forwarded because its slot must not be free while scriptc still runs.
    return await start(program, { stdio, env, forwardSignals: true, limitMs: limit })
  } finally {
    giveBack()
  }
}

/**
 * Runs scriptc. Everything that compiles goes through here, so that the checkouts that share this
 * machine can queue for it: see `limits.ts`.
 */
export async function runScriptc(args: readonly string[], stdio: "inherit" | "pipe"): Promise<End> {
  const queue = readQueue()
  const program = [launcher, ...args]
  return queue === null ? start(program, { stdio }) : compileInSlot(queue, program, stdio, limitMs)
}
