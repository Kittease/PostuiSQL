import { fileURLToPath } from "node:url"
import { readQueue } from "./limits.ts"
import { type End, run } from "./run.ts"
import { takeSlot } from "./slots.ts"

const launcher = fileURLToPath(import.meta.resolve("scriptc/launcher.mjs"))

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
    // scriptc 0.6.0 leaves its type checker running for the next compile, with up to 450 MB. With
    // many checkouts, those idle programs fill the memory. The variable is not documented.
    const env = { SCRIPTC_CHECKER_SERVER: "0", ...process.env }
    // The signals are forwarded because its slot must not be free while scriptc still runs.
    return await start(args, { stdio, env, forwardSignals: true })
  } finally {
    giveBack()
  }
}
