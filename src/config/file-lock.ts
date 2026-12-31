// Lets one program at a time change a file that several PostuiSQL write to, such as a history.
import { closeSync, statSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { makeFolder, openNewFile, removeFile } from "./disk.ts"

/** How long the same lock can stay before it is taken for one that a crash left, in milliseconds. */
export const lockPatienceMs = 1000

/** How long to wait before looking at the lock again, in milliseconds. */
const retryMs = 5

/** The file that is there while another one is being changed. */
export function lockOf(path: string): string {
  return join(dirname(path), `.${basename(path)}.lock`)
}

/**
 * Waits until no other call, in this program or another, holds the lock of a file, and takes it.
 * Returns what gives it back: call it soon and without waiting for anything, since the others wait.
 *
 * @param directoryMode the permissions of the directories to create for the file.
 */
export async function lockFile(path: string, directoryMode: number): Promise<() => void> {
  const lock = lockOf(path)
  makeFolder(dirname(path), directoryMode)
  await take(lock)
  return () => removeFile(lock)
}

async function take(lock: string): Promise<void> {
  // Which lock is there, by its time, and since when.
  let seen = 0
  let since = Date.now()
  for (;;) {
    let code = ""
    try {
      closeSync(openNewFile(lock, 0o600))
      return
    } catch (error) {
      code = (error as NodeJS.ErrnoException).code ?? ""
      if (!isHeld(code)) {
        throw error
      }
      const found = statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? 0
      if (found !== seen) {
        seen = found
        since = Date.now()
      } else if (Date.now() - since >= lockPatienceMs) {
        if (code !== "EEXIST") {
          throw error
        }
        removeFile(lock)
        since = Date.now()
      }
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, retryMs)
    })
  }
}

/** Whether an error means that the lock is there. Windows has other ones while it is being deleted. */
function isHeld(code: string): boolean {
  return (
    code === "EEXIST" ||
    (process.platform === "win32" && (code === "EPERM" || code === "EACCES" || code === "EBUSY"))
  )
}
