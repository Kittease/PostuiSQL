import { randomBytes } from "node:crypto"
import {
  chmodSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { basename, dirname, join } from "node:path"
import type { Scope } from "../core/index.ts"

/**
 * Replaces a configuration file as `replaceFile` does. In the user scope it is readable by its owner
 * only; in the repository scope it is a file like any other.
 */
export function writeConfigFile(path: string, content: string, scope: Scope): void {
  replaceFile(path, content, scope === "user")
}

/**
 * Replaces a file in one step: a reader, or a crash, sees the old content or the new one, never a
 * part of it. Missing directories are created. An existing file keeps its permissions.
 *
 * @param ownerOnly makes the file readable by its owner only (`0600`, new directories `0700`).
 */
export function replaceFile(path: string, content: string, ownerOnly: boolean): void {
  let temporary: string | undefined
  try {
    mkdirSync(dirname(path), { recursive: true, mode: directoryMode(ownerOnly) })
    // Renaming over a symbolic link would replace the link, so write beside the file it leads to.
    const target = resolveLink(path)
    const mode = ownerOnly ? 0o600 : permissions(target)
    const suffix = randomBytes(6).toString("hex")
    temporary = join(dirname(target), `.${basename(target)}.${suffix}.tmp`)
    writeDurably(temporary, content, mode ?? 0o666)
    if (mode !== undefined) {
      // The process umask applies to a new file, and may have removed some of the permissions.
      chmodSync(temporary, mode)
    }
    renameSync(temporary, target)
  } catch (error) {
    if (temporary !== undefined) {
      rmSync(temporary, { force: true })
    }
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`Could not save ${path}: ${reason}`, { cause: error })
  }
}

/**
 * Adds to the end of a file. The file and its directories are created when they are missing.
 *
 * @param ownerOnly makes the file readable by its owner only, before anything is added.
 */
export function addToFile(path: string, content: string, ownerOnly: boolean): void {
  try {
    mkdirSync(dirname(path), { recursive: true, mode: directoryMode(ownerOnly) })
    const file = openSync(path, "a", ownerOnly ? 0o600 : 0o666)
    try {
      if (ownerOnly) {
        chmodSync(path, 0o600)
      }
      writeFileSync(file, content)
    } finally {
      closeSync(file)
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`Could not save ${path}: ${reason}`, { cause: error })
  }
}

/** The permissions of the directories to create. */
function directoryMode(ownerOnly: boolean): number {
  return ownerOnly ? 0o700 : 0o777
}

/** Creates a file and waits until its content is on the disk. */
function writeDurably(path: string, content: string, mode: number): void {
  const file = openSync(path, "wx", mode)
  try {
    writeFileSync(file, content)
    fsyncSync(file)
  } finally {
    closeSync(file)
  }
}

function resolveLink(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/** The permissions of a file, or undefined when it does not exist yet. */
function permissions(path: string): number | undefined {
  const status = statSync(path, { throwIfNoEntry: false })
  return status === undefined ? undefined : status.mode & 0o777
}
