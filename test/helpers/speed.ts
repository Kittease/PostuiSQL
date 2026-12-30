// Limits in time for tests that share the machine with other programs.
import { availableParallelism, loadavg } from "node:os"

/** How much longer everything can take on a busy machine. */
const busyFactor = 20

/**
 * The limit to compare a measured time with: `ms`, and 20 times more while more programs want to run
 * than there are processors. A slow algorithm still fails on a calm machine, as in CI, and a very
 * slow one everywhere. Windows does not tell its load, so its limits are never longer.
 */
export function timeLimit(ms: number): number {
  // The averages of 1, 5 and 15 minutes: the first one is late when the load comes and goes.
  return Math.max(...loadavg()) > availableParallelism() ? ms * busyFactor : ms
}
