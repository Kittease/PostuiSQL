// Finds what the interface opens: a profile or a URL of the command line, or else what the project
// gives its programs.
import { usageError } from "./cli/errors.ts"
import { chooseProfile, readProfiles } from "./cli/profile.ts"
import { databaseUrlVariable, type EnvFiles, findDatabaseUrl } from "./config/database-url.ts"
import type { PathEnvironment } from "./config/paths.ts"
import { type ConfigService, type System, type UnsavedServer, visible } from "./core/index.ts"
import { defaultEngine, engineOfUrl, urlRule } from "./engines/index.ts"
import type { Offer } from "./ui/profiles/temporary.ts"
import type { Start } from "./ui/start.ts"

/**
 * Finds what `postuisql <target>` opens. A profile that does not exist and a URL that cannot be
 * used are mistakes in the command line.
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
  return { kind: "profile", profile: chooseProfile(await readProfiles(config, note), target) }
}

/**
 * The URL of a system that has no engine here, such as `mysql://`, `file:./dev.db` or
 * `prisma+postgres://`. One that starts almost as those of PostgreSQL is a mistake instead.
 */
const foreignUrl = /^(?!postg)([a-z][a-z0-9+.-]*:\/\/|(file|sqlite|jdbc):)/i

/**
 * Finds the connection to offer when the command line names none: that of `DATABASE_URL`, or of a
 * `.env` file. Never throws: what is wrong is a sentence of the offer, without the value. The URL of
 * another database system is not a mistake, and counts as none until its engine is there.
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
      return { temporary: { name, server: serverOf(url, system) }, problem: null }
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
 */
export function serverOf(url: string, system?: System): UnsavedServer {
  const engine = engineOfUrl(url.trimStart())
  if (engine === null && /^\s*[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    throw usageError(urlRule())
  }
  try {
    // A text that starts with no scheme can still be one of libpq, such as `host=db dbname=shop`.
    return (engine ?? defaultEngine()).profile.readUrl(url, system)
  } catch (error) {
    throw usageError(error instanceof Error ? error.message : String(error))
  }
}
