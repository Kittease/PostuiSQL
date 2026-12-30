// The files the user names, and those that keep the state of the app, on the disk.
import { readdirSync, rmSync, statSync } from "node:fs"
import { join } from "node:path"
import type { FileEntry, FileService } from "../core/index.ts"
import { addToFile, replaceFile } from "./files.ts"
import { expandHome, type PathEnvironment } from "./paths.ts"
import { createTextFiles } from "./text-files.ts"

/** Creates the files of this computer. `environment` tells where the home directory is. */
export function createFileService(environment: PathEnvironment): FileService {
  const texts = createTextFiles()
  const place = (path: string) => expandHome(environment, path)

  return {
    readText: (path) => texts.readText(place(path)),
    writeText: async (path, text, options) => {
      replaceFile(place(path), text, options?.private === true)
    },
    appendText: async (path, text, options) => {
      addToFile(place(path), text, options?.private === true)
    },
    list: async (path) => listDirectory(place(path)),
    remove: async (path) => {
      const file = place(path)
      try {
        rmSync(file, { force: true })
      } catch (error) {
        throw failure("delete", file, error)
      }
    },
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
