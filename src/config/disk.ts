// Creates and removes files and folders, and opens files. The rest of `src/` must use these functions
// for that: the linter refuses those of `node:fs`.
//
// On Windows, scriptc 0.6.0 gives many functions of `node:fs` the UTF-8 bytes of a path where the
// system expects those of its code page. `José` becomes `JosÃ©`: a folder gets the wrong name or is
// refused, and a file is not found. Those that are right are `statSync`, `lstatSync`, `readdirSync`,
// `readFileSync`, `realpathSync`, `renameSync`, `openSync` with a number as flags, and
// `process.chdir`. A name of ASCII characters is always right. So for any other path, this module goes
// to the folder above, where the path is only a name, and works there under a name in ASCII.
import { randomBytes } from "node:crypto"
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { basename, dirname } from "node:path"

/** Creates a folder, and those above it that are missing, with these permissions. */
export function makeFolder(path: string, mode: number): void {
  if (isMisread(path)) {
    makeByPlainName(path)
  } else {
    mkdirSync(path, { recursive: true, mode })
  }
}

/** Creates a folder whose name is `prefix` and random characters, and returns its path. */
export function makeTemporaryFolder(prefix: string): string {
  if (!isMisread(prefix)) {
    return mkdtempSync(prefix)
  }
  const path = prefix + randomBytes(6).toString("hex")
  makeByPlainName(path)
  return path
}

/** Removes a file, or a link and not what it leads to. Does nothing when there is none. */
export function removeFile(path: string): void {
  if (!isMisread(path)) {
    rmSync(path, { force: true })
    return
  }
  const found = lstatSync(path, { throwIfNoEntry: false })
  if (found?.isDirectory() === true) {
    throw new Error("it is a folder.")
  }
  if (found !== undefined) {
    inFolder(dirname(path), () => removeHere(basename(path)))
  }
}

/** Removes a folder and all it holds. Does nothing when there is none. */
export function removeFolder(path: string): void {
  // On Windows whatever its own path is, because of the names of what it holds.
  if (process.platform !== "win32") {
    rmSync(path, { recursive: true, force: true })
  } else if (lstatSync(path, { throwIfNoEntry: false }) !== undefined) {
    inFolder(dirname(path), () => removeHere(basename(path)))
  }
}

/** Reads the first bytes of a file, however large it is. Those after its end are 0. */
export function readStart(path: string, length: number): Uint8Array {
  const bytes = new Uint8Array(length)
  const file = openToRead(path)
  try {
    readSync(file, bytes, 0, length, 0)
  } finally {
    closeSync(file)
  }
  return bytes
}

/** Opens a file to read it. */
export function openToRead(path: string): number {
  return openSync(path, flagsOf("read"))
}

/**
 * Reads an open file from a position, into `bytes` after the first `from` ones. Returns how many
 * bytes were read: 0 at the end of the file.
 */
export function readInto(file: number, bytes: Uint8Array, from: number, position: number): number {
  return readSync(file, bytes, from, bytes.length - from, position)
}

/** Creates a file and opens it to write. Throws `EEXIST` when there is one already. */
export function openNewFile(path: string, mode: number): number {
  return isMisread(path) ? openSync(path, flagsOf("new"), mode) : openSync(path, "wx", mode)
}

/** Opens a file to write at its end. It is created when it is missing. */
export function openToAppend(path: string, mode: number): number {
  return isMisread(path) ? openSync(path, flagsOf("append"), mode) : openSync(path, "a", mode)
}

/** Writes a text to an open file. */
export function writeText(file: number, text: string): void {
  writeFileSync(file, text)
}

/** Creates a file with a text. */
export function writeNewFile(path: string, text: string, mode: number): void {
  const file = openNewFile(path, mode)
  try {
    writeText(file, text)
  } finally {
    closeSync(file)
  }
}

/** Sets the permissions of a file that this program has just opened to write. */
export function setPermissions(path: string, mode: number): void {
  // Windows only knows whether a file is read-only, and this one is not: it could be opened.
  if (!isMisread(path)) {
    chmodSync(path, mode)
  }
}

/** Whether there is a file or a folder. False when the system does not let us know. */
export function exists(path: string): boolean {
  if (!isMisread(path)) {
    return existsSync(path)
  }
  try {
    return statSync(path, { throwIfNoEntry: false }) !== undefined
  } catch {
    return false
  }
}

function isAscii(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    if (text.charCodeAt(index) > 0x7f) {
      return false
    }
  }
  return true
}

/** Whether functions of `node:fs` can take a path for another. With Node too, to act the same. */
function isMisread(path: string): boolean {
  return process.platform === "win32" && !isAscii(path)
}

/**
 * The flags as a number that is only known when the program runs: scriptc turns those that it can
 * read in the source into the call that misreads the path.
 */
function flagsOf(use: "read" | "new" | "append"): number {
  const { O_APPEND, O_CREAT, O_EXCL, O_RDONLY, O_WRONLY } = constants
  return use === "read" ? O_RDONLY : O_WRONLY | O_CREAT | (use === "new" ? O_EXCL : O_APPEND)
}

/** Works in a folder as the current one. `work` must not wait, since the whole program is there. */
function inFolder(folder: string, work: () => void): void {
  const before = process.cwd()
  process.chdir(folder)
  try {
    work()
  } finally {
    process.chdir(before)
  }
}

function plainName(): string {
  return `.postuisql-${randomBytes(6).toString("hex")}`
}

function makeByPlainName(path: string): void {
  const found = statSync(path, { throwIfNoEntry: false })
  if (found?.isDirectory() === true) {
    return
  }
  const above = dirname(path)
  if (found !== undefined || above === path) {
    throw new Error(`${path} is not a folder.`)
  }
  makeByPlainName(above)
  inFolder(above, () => {
    const name = basename(path)
    const plain = isAscii(name) ? name : plainName()
    // No error when another program has just created it.
    mkdirSync(plain, { recursive: true })
    if (plain === name) {
      return
    }
    try {
      renameSync(plain, name)
    } catch (error) {
      rmdirSync(plain)
      if (statSync(name, { throwIfNoEntry: false })?.isDirectory() !== true) {
        throw error
      }
    }
  })
}

/** Removes a file, or a folder and all it holds, of the current folder. */
function removeHere(name: string): void {
  const isFolder = lstatSync(name, { throwIfNoEntry: false })?.isDirectory() === true
  if (isFolder) {
    inFolder(name, () => {
      for (const inside of readdirSync(".")) {
        removeHere(inside)
      }
    })
  }
  const plain = isAscii(name) ? name : plainName()
  if (plain !== name) {
    try {
      renameSync(name, plain)
    } catch (error) {
      if (lstatSync(name, { throwIfNoEntry: false }) === undefined) {
        // Another program has just removed it.
        return
      }
      throw error
    }
  }
  try {
    if (isFolder) {
      rmdirSync(plain)
    } else {
      rmSync(plain, { force: true })
    }
  } catch (error) {
    if (plain !== name) {
      renameSync(plain, name)
    }
    throw error
  }
}
