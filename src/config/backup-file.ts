// Keeps what makes a backup away from its path until it is whole. "One backup, step by step", in
// `docs/spec.md`, has the rules.
import { randomBytes } from "node:crypto"
import { closeSync, fsyncSync, lstatSync, renameSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import type { BackupOptions } from "../core/backup.ts"
import { cancelledError } from "../core/errors.ts"
import {
  makeFolder,
  openNewFile,
  openToAppend,
  removeFile,
  removeFolder,
  setPermissions,
} from "./disk.ts"
import { notSaved } from "./files.ts"

/** How often the size of the file is looked at. */
const progressMs = 250

/**
 * Creates a file that only its owner can read, once `make` wrote it whole. Nothing is at the path
 * before. When it rejects, nothing is left there, nor beside it. A file that is already there stays,
 * and the call rejects.
 *
 * @param path a whole path. Its folder is created when it is missing, for its owner only.
 * @param make writes the file that it is given and checks it. That file does not exist yet, its name is
 * in ASCII, and it is alone in a folder that only the user can open.
 */
export async function createWholeFile(
  path: string,
  make: (file: string) => Promise<void>,
  { signal, onProgress }: Pick<BackupOptions, "signal" | "onProgress"> = {},
): Promise<void> {
  const hidden = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString("hex")}.tmp`)
  const file = join(hidden, "backup")
  let isTaken: boolean
  try {
    isTaken = lstatSync(path, { throwIfNoEntry: false }) !== undefined
    if (!isTaken) {
      makeFolder(dirname(path), 0o700)
      makeFolder(hidden, 0o700)
    }
  } catch (error) {
    throw notSaved(path, error)
  }
  if (isTaken) {
    throw takenError(path)
  }

  let size = 0
  const watcher = setInterval(() => {
    size = sizeOf(file) ?? size
    onProgress?.(size)
  }, progressMs)
  try {
    await make(file)
    if (signal?.aborted === true) {
      throw cancelledError()
    }
    const written = sizeOf(file)
    if (written === null) {
      throw new Error("The backup was not written, and nothing says why.")
    }
    size = written
    try {
      finish(file, path)
    } catch (error) {
      const isLate = (error as NodeJS.ErrnoException).code === "EEXIST"
      throw isLate ? takenError(path) : notSaved(path, error)
    }
  } catch (error) {
    clearInterval(watcher)
    throw discard(hidden, error)
  }
  clearInterval(watcher)
  try {
    removeFolder(hidden)
  } catch {
    // It is empty, and the backup is in its place.
  }
  onProgress?.(size)
}

/** Waits until the file is on the disk, and moves it to its name. */
function finish(file: string, path: string): void {
  const opened = openToAppend(file, 0o600)
  try {
    setPermissions(file, 0o600)
    fsyncSync(opened)
  } finally {
    closeSync(opened)
  }
  // Renaming replaces what is there. So we take the name first, which fails when somebody has it, and
  // then only replace our own empty file. A hard link would do it in one step, but not on every disk.
  closeSync(openNewFile(path, 0o600))
  try {
    renameSync(file, path)
  } catch (error) {
    removeFile(path)
    throw error
  }
}

/** Removes what was written. Returns the error to throw, which names what could not be removed. */
function discard(hidden: string, error: unknown): unknown {
  try {
    removeFolder(hidden)
    return error
  } catch {
    const message = error instanceof Error ? error.message : String(error)
    return new Error(
      `${message}\nA part of the backup is still in ${hidden}. Delete this folder.`,
      {
        cause: error,
      },
    )
  }
}

/** The size of a file, or null when there is none. */
function sizeOf(file: string): number | null {
  try {
    const found = lstatSync(file, { throwIfNoEntry: false })
    return found?.isFile() === true ? found.size : null
  } catch {
    return null
  }
}

function takenError(path: string): Error {
  return new Error(`${path} is already there, and a backup never replaces a file.`)
}
