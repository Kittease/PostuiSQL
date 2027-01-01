import { fileURLToPath } from "node:url"
import { readQueue } from "./limits.ts"
import { type End, run } from "./run.ts"
import { takeSlot } from "./slots.ts"

const launcher = fileURLToPath(import.meta.resolve("scriptc/launcher.mjs"))

/**
 * With many checkouts, the programs that scriptc 0.6.0 leaves running for the next compile fill the
 * memory, and the slots do not count them. Neither variable is documented.
 *
 * - The type checker has up to 450 MB.
 * - The code generator has up to 1.3 GB, for 10 minutes, and there are as many as compiles ran at the
 *   same time, in each checkout.
 */
const withoutServers = { SCRIPTC_CHECKER_SERVER: "0", SCRIPTC_CODEGEN_SERVER: "0" }

async function start(args: readonly string[], options: Parameters<typeof run>[2]): Promise<End> {
  try {
    return await run(process.execPath, [launcher, ...args], options)
  } catch (error) {
    const reason = error instanceof Error ? error.message : error
    throw new Error(`Could not start scriptc: ${reason}. Run npm ci and try again.`)
  }
}

/**
 * Runs scriptc. Everything that compiles goes through here, so that the checkouts that share this
 * machine can queue for it: see `limits.ts`.
 */
export async function runScriptc(args: readonly string[], stdio: "inherit" | "pipe"): Promise<End> {
  const queue = readQueue()
  if (queue === null) {
    return start(args, { stdio })
  }
  const giveBack = await takeSlot(queue)
  try {
    const env = { ...withoutServers, ...process.env }
    // The signals are forwarded because its slot must not be free while scriptc still runs.
    return await start(args, { stdio, env, forwardSignals: true })
  } finally {
    giveBack()
  }
}
