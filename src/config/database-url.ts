// Finds the connection that a project gives its programs: the `DATABASE_URL` variable, or the one of
// the nearest `.env` file.
import { statSync } from "node:fs"
import { exists } from "./disk.ts"
import { readEnvVariable } from "./env-file.ts"
import { directoriesUp, entryOf, type PathEnvironment } from "./paths.ts"
import { createTextFiles } from "./text-files.ts"

/** The variable that holds the URL. */
export const databaseUrlVariable = "DATABASE_URL"

/** What the search looks at on the disk. Tests give their own. */
export interface EnvFiles {
  /** Whether there is a file to read, and not a directory or a pipe that could make us wait. */
  isFile: (path: string) => boolean
  exists: (path: string) => boolean
  readText: (path: string) => Promise<string | null>
}

/** What was found. */
export interface FoundDatabaseUrl {
  /** What the user knows it by: `DATABASE_URL`, `.env` or `../.env`. */
  readonly name: string
  /** The value as it is written, which can have a password: never log, print or save it. */
  readonly url: string
  /** Why there is no value to use, as a sentence, or null. */
  readonly problem: string | null
}

/** The files of this computer. */
export function systemEnvFiles(): EnvFiles {
  const texts = createTextFiles()
  return {
    isFile: (path) => {
      try {
        return statSync(path).isFile()
      } catch {
        return false
      }
    },
    exists: (path) => exists(path),
    readText: (path) => texts.readText(path),
  }
}

/**
 * Looks for `DATABASE_URL` in the environment, then in the nearest `.env` file that has it. The
 * search goes up from `start` and ends with the root of the repository, the home directory or the root
 * of the filesystem. A file that cannot be read, or whose line is wrong, ends it too: another
 * database than the one of the project must not be opened in silence.
 *
 * @param start where to begin, in place of the working directory.
 */
export async function findDatabaseUrl(
  environment: PathEnvironment,
  files: EnvFiles,
  start?: string,
): Promise<FoundDatabaseUrl | null> {
  const value = environment.env[databaseUrlVariable] ?? ""
  if (value !== "") {
    return { name: databaseUrlVariable, url: value, problem: null }
  }
  let name = ".env"
  for (const directory of directoriesUp(environment, start)) {
    const path = entryOf(environment, directory, ".env")
    const found = files.isFile(path) ? await readFrom(path, name, files) : null
    if (found !== null) {
      return found
    }
    // A file in a worktree, a directory elsewhere.
    if (files.exists(entryOf(environment, directory, ".git"))) {
      return null
    }
    name = `../${name}`
  }
  return null
}

/** Reads one file. Gives null when it does not have the variable. */
async function readFrom(
  path: string,
  name: string,
  files: EnvFiles,
): Promise<FoundDatabaseUrl | null> {
  let text: string
  try {
    text = (await files.readText(path)) ?? ""
  } catch (error) {
    return { name, url: "", problem: error instanceof Error ? error.message : String(error) }
  }
  const variable = readEnvVariable(text, databaseUrlVariable)
  if (variable.kind === "missing") {
    return null
  }
  if (variable.kind === "found") {
    return { name, url: variable.value, problem: null }
  }
  const { line, reason } = variable
  const problem = `${databaseUrlVariable} was not read: line ${line} of ${path} ${reason}.`
  return { name, url: "", problem }
}
