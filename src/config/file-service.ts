// The files the user names, and those that keep the state of the app, on the disk.
import { lstatSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import type { FileEntry, FileService, FileWriter } from "../core/index.ts"
import { removeFile } from "./disk.ts"
import { lockFile } from "./file-lock.ts"
import { addToFile, directoryMode, FileReplacement, notSaved, replaceFile } from "./files.ts"
import { expandHome, type PathEnvironment } from "./paths.ts"
import { createTextFiles, openTextReader, readTextFile } from "./text-files.ts"

/** Creates the files of this computer. `environment` tells where the home directory is. */
export function createFileService(environment: PathEnvironment): FileService {
  const texts = createTextFiles()
  const place = (path: string) => expandHome(environment, path)

  return {
    readText: (path) => texts.readText(place(path)),
    openReader: async (path) => openTextReader(place(path)),
    writeText: async (path, text, options) => {
      replaceFile(place(path), text, options?.private === true)
    },
    appendText: async (path, text, options) => {
      const file = place(path)
      const ownerOnly = options?.private === true
      await lockToWrite(file, ownerOnly, () => addToFile(file, text, ownerOnly))
    },
    changeText: async (path, change, options) => {
      const file = place(path)
      const ownerOnly = options?.private === true
      if ((await texts.readText(file)) === null) {
        return
      }
      await lockToWrite(file, ownerOnly, () => {
        const text = readTextFile(file)
        const changed = text === null ? null : change(text)
        if (changed !== null) {
          replaceFile(file, changed, ownerOnly)
        }
      })
    },
    openWriter: async (path, options) => writerOf(place(path), options?.private === true),
    kindOf: async (path) => {
      const file = place(path)
      try {
        const entry = lstatSync(file, { throwIfNoEntry: false })
        return entry === undefined ? null : kindOf(file)
      } catch (error) {
        throw failure("look at", file, error)
      }
    },
    list: async (path) => listDirectory(place(path)),
    remove: async (path) => {
      const file = place(path)
      try {
        removeFile(file)
      } catch (error) {
        throw failure("delete", file, error)
      }
    },
  }
}

/** Writes a file while no other PostuiSQL does. An error of the lock names the file too. */
async function lockToWrite(path: string, ownerOnly: boolean, write: () => void): Promise<void> {
  let unlock: () => void
  try {
    unlock = await lockFile(path, directoryMode(ownerOnly))
  } catch (error) {
    throw notSaved(path, error)
  }
  try {
    write()
  } finally {
    unlock()
  }
}

function writerOf(path: string, ownerOnly: boolean): FileWriter {
  const replacement = new FileReplacement(path, ownerOnly)
  return {
    write: async (text) => replacement.write(text),
    finish: async () => replacement.finish(),
    discard: async () => replacement.discard(),
  }
}

function listDirectory(path: string): readonly FileEntry[] {
  let names: string[]
  try {
    names = readdirSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return []
    }
    throw failure("list", path, error)
  }
  return names.sort().map((name) => ({ name, kind: kindOf(join(path, name)) }))
}

/** What a path leads to, through symbolic links. A link that leads nowhere counts as a file. */
function kindOf(path: string): FileEntry["kind"] {
  try {
    return statSync(path).isDirectory() ? "directory" : "file"
  } catch {
    return "file"
  }
}

function failure(action: string, path: string, error: unknown): Error {
  const reason = error instanceof Error ? error.message : String(error)
  return new Error(`Could not ${action} ${path}: ${reason}`, { cause: error })
}
