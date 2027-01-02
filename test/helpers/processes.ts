// How a test ends what it started, once it is over.
import { hasCode } from "../../scripts/slots.ts"

/**
 * Ends a process, if it is still there. To look first is not enough: the end of one can end the next, as
 * the `ssh` of a tunnel follows the program that started it.
 */
export function endProcess(pid: number): void {
  // For the system, 0 is our own group.
  if (pid === 0) {
    return
  }
  try {
    process.kill(pid, "SIGKILL")
  } catch (error) {
    if (!hasCode(error, "ESRCH")) {
      throw error
    }
  }
}
