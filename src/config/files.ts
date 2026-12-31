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
  const replacement = new FileReplacement(path, ownerOnly)
  try {
    replacement.write(content)
    replacement.finish()
  } catch (error) {
    replacement.discard()
    throw error
  }
}

/**
 * The new content of a file, written in parts beside it, then put in its place in one step. It ends
 * with `finish` or `discard`, also after an error. See `replaceFile`.
 */
export class FileReplacement {
  readonly #path: string
  /** Where the file really is: renaming over a symbolic link would replace the link. */
  readonly #target: string
  readonly #temporary: string
  /** The permissions to give, or undefined for the usual ones of a new file. */
  readonly #mode: number | undefined
  /** The open file, or null once closed. */
  #file: number | null = null
  #isOver = false

  /** Creates the temporary file, and the directories that are missing. */
  constructor(path: string, ownerOnly: boolean) {
    this.#path = path
    try {
      mkdirSync(dirname(path), { recursive: true, mode: directoryMode(ownerOnly) })
      this.#target = resolveLink(path)
      this.#mode = ownerOnly ? 0o600 : permissions(this.#target)
      const suffix = randomBytes(6).toString("hex")
      this.#temporary = join(dirname(this.#target), `.${basename(this.#target)}.${suffix}.tmp`)
      this.#file = openSync(this.#temporary, "wx", this.#mode ?? 0o666)
    } catch (error) {
      throw notSaved(path, error)
    }
  }

  /** Adds to the end. */
  write(content: string): void {
    try {
      if (this.#file === null) {
        throw new Error("it is already closed.")
      }
      writeFileSync(this.#file, content)
    } catch (error) {
      throw notSaved(this.#path, error)
    }
  }

  /** Waits until the content is on the disk, then replaces the file. */
  finish(): void {
    try {
      if (this.#file !== null) {
        fsyncSync(this.#file)
      }
      this.#close()
      if (this.#mode !== undefined) {
        // The process umask applies to a new file, and may have removed some of the permissions.
        chmodSync(this.#temporary, this.#mode)
      }
      renameSync(this.#temporary, this.#target)
      this.#isOver = true
    } catch (error) {
      throw notSaved(this.#path, error)
    }
  }

  /** Deletes what was written, unless it replaced the file. */
  discard(): void {
    if (this.#isOver) {
      return
    }
    this.#isOver = true
    try {
      this.#close()
    } finally {
      rmSync(this.#temporary, { force: true })
    }
  }

  #close(): void {
    const file = this.#file
    this.#file = null
    if (file !== null) {
      closeSync(file)
    }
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
    throw notSaved(path, error)
  }
}

/** The error of a file that cannot be written, which names it. */
export function notSaved(path: string, error: unknown): Error {
  const reason = error instanceof Error ? error.message : String(error)
  return new Error(`Could not save ${path}: ${reason}`, { cause: error })
}

/** The permissions of the directories to create. */
export function directoryMode(ownerOnly: boolean): number {
  return ownerOnly ? 0o700 : 0o777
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
