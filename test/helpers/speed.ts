// Limits in time for tests that share the machine with other programs.
import { availableParallelism, loadavg, platform } from "node:os"

/** What tells whether a machine is busy. */
interface Machine {
  readonly system: NodeJS.Platform
  /** How many programs want to run. Always 0 on Windows. */
  readonly load: number
  readonly processors: number
  /** The variable `CI`, which GitHub and other hosts of runners set to `true`. */
  readonly ci?: string | undefined
}

function thisMachine(): Machine {
  // The averages of 1, 5 and 15 minutes: the first one is late when the load comes and goes.
  const load = Math.max(...loadavg())
  return { system: platform(), load, processors: availableParallelism(), ci: process.env.CI }
}

/** How much longer everything can take on a busy machine. */
const busyFactor = 20

/**
 * The limit to compare a measured time with: `ms`, and 20 times more while more programs want to run
 * than there are processors. A slow algorithm fails on the calm machine of a developer, and a very slow
 * one everywhere. Two machines always count as busy, because their load does not tell it: Windows gives
 * none, and a runner of CI shares its processors and its disk with others that it does not see.
 *
 * So a test that stops something needs work that lasts longer than 20 times its limit.
 */
export function timeLimit(ms: number, machine: Machine = thisMachine()): number {
  const { system, load, processors, ci } = machine
  const isBusy = system === "win32" || ci === "true" || load > processors
  return isBusy ? ms * busyFactor : ms
}
