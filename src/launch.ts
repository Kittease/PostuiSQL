// Finds what the interface opens: a profile or a URL of the command line, or else what the project
// gives its programs.
import { dirname, resolve } from "node:path"
import { usageError } from "./cli/errors.ts"
import { chooseProfile, readProfiles } from "./cli/profile.ts"
import { databaseUrlVariable, type EnvFiles, findDatabaseUrl } from "./config/database-url.ts"
import type { PathEnvironment } from "./config/paths.ts"
import {
  type ConfigService,
  fileTarget,
  findByName,
  type System,
  type UnsavedServer,
  visible,
} from "./core/index.ts"
import { defaultEngine, engineOf, engineOfUrl, engines, urlRule } from "./engines/index.ts"
import type { Offer } from "./ui/profiles/temporary.ts"
import type { Start } from "./ui/start.ts"

/**
 * Finds what `postuisql <target>` opens: a URL, a saved profile, or else a file. A profile that does
 * not exist and a URL that cannot be used are mistakes in the command line.
 *
 * @param note receives what is wrong in the files of the profiles.
 */
export async function startOf(
  target: string,
  config: ConfigService,
  note: (line: string) => Promise<void>,
): Promise<Start> {
  if (target.includes("://")) {
    return { kind: "server", server: serverOf(target) }
  }
  const profiles = await readProfiles(config, note)
  // A saved profile first, whatever its name looks like.
  if (findByName(profiles, target) === null) {
    const server = engineOfUrl(target) === null ? fileNamed(target) : serverOf(target)
    if (server !== null) {
      return { kind: "server", server }
    }
  }
  return { kind: "profile", profile: chooseProfile(profiles, target) }
}

/**
 * The database in the file that a word of the command line names, or null when it names none. A word
 * that can only be a file, and does not lead to a database, is a mistake.
 */
function fileNamed(word: string): UnsavedServer | null {
  for (const { id, name, profile } of engines) {
    const { files } = profile
    if (files !== null) {
      const path = files.resolve(word)
      if (files.isDatabase(path)) {
        return { target: fileTarget(id, path, false), password: null, options: {}, warnings: [] }
      }
      if (files.isNamedAsOne(word)) {
        throw usageError(
          `There is no profile "${word}", and ${path} is not a ${name} file that can be read. Check its path.`,
        )
      }
    }
  }
  return null
}

/**
 * The URL of a system that has no engine here, such as `mongodb://`, `file:./dev.db` or
 * `prisma+postgres://`. One that starts almost as those of PostgreSQL is a mistake instead.
 */
const foreignUrl = /^(?!postg)([a-z][a-z0-9+.-]*:\/\/|(file|sqlite|jdbc):)/i

/**
 * Finds the connection to offer when the command line names none: that of `DATABASE_URL`, or of a
 * `.env` file. Never throws: what is wrong is a sentence of the offer, without the value. The URL of
 * another database system is not a mistake, and counts as none until its engine is there. So does the
 * one of a file that is not there: other programs do not all read such a URL in the same way.
 *
 * @param start where to look for `.env`, in place of the working directory.
 */
export async function offerOf(
  environment: PathEnvironment,
  files: EnvFiles,
  start?: string,
  system?: System,
): Promise<Offer> {
  const found = await findDatabaseUrl(environment, files, start)
  if (found === null || (engineOfUrl(found.url) === null && foreignUrl.test(found.url))) {
    return { temporary: null, problem: null }
  }
  const { name, url } = found
  let { problem } = found
  if (problem === null) {
    try {
      // Checked here: any other text could be shown in the message, and have a password.
      if (engineOfUrl(url) === null) {
        throw usageError(urlRule())
      }
      // A relative path starts where the URL is written.
      const origin = resolve(
        environment.cwd,
        start ?? ".",
        name === databaseUrlVariable ? "." : dirname(name),
      )
      const server = serverOf(url, system, origin)
      const files = engineOf(server.target).profile.files
      return files?.isDatabase(server.target.database) === false
        ? { temporary: null, problem: null }
        : { temporary: { name, server }, problem: null }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      const place = name === databaseUrlVariable ? "the environment" : name
      problem = `The ${databaseUrlVariable} of ${place} was not used. ${reason}`
    }
  }
  return { temporary: null, problem: visible(problem) }
}

/**
 * Reads the URL of a server, by the rules of its engine: `ProfileRules.readUrl` tells what it does
 * with what the URL leaves out. The password that it does not have is left to `SecretService.find`.
 *
 * @param directory where the relative path of a file starts, in place of the working directory.
 */
export function serverOf(url: string, system?: System, directory?: string): UnsavedServer {
  const engine = engineOfUrl(url.trimStart())
  if (engine === null && /^\s*[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    throw usageError(urlRule())
  }
  try {
    // A text that starts with no scheme can still be one of libpq, such as `host=db dbname=shop`.
    return (engine ?? defaultEngine()).profile.readUrl(url, system, directory)
  } catch (error) {
    throw usageError(error instanceof Error ? error.message : String(error))
  }
}
