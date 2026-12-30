// Limits in time for tests that share the machine with other programs.
import { availableParallelism, loadavg, platform } from "node:os"

/** What tells whether a machine is busy. */
interface Machine {
  readonly system: NodeJS.Platform
  /** How many programs want to run. Always 0 on Windows. */
  readonly load: number
  readonly processors: number
}

function thisMachine(): Machine {
  // The averages of 1, 5 and 15 minutes: the first one is late when the load comes and goes.
  const load = Math.max(...loadavg())
  return { system: platform(), load, processors: availableParallelism() }
}

/** How much longer everything can take on a busy machine. */
const busyFactor = 20

/**
 * The limit to compare a measured time with: `ms`, and 20 times more while more programs want to run
 * than there are processors. A slow algorithm still fails on a calm machine, as macOS and Linux in
 * CI, and a very slow one everywhere. Windows does not tell its load, so it always counts as busy.
 */
export function timeLimit(ms: number, machine: Machine = thisMachine()): number {
  const { system, load, processors } = machine
  return system === "win32" || load > processors ? ms * busyFactor : ms
}
