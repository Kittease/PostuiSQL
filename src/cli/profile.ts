// What the commands that take a `<profile>` share: finding it, and connecting to its server.
import {
  type ConfigService,
  type Connection,
  ConnectionError,
  type Dialect,
  type FoundPassword,
  findByName,
  isCancelled,
  type Profile,
  type ProfileRules,
  RefusedError,
  ServerError,
  targetOf,
} from "../core/index.ts"
import { engineOf, engineOfUrl, hasPassword } from "../engines/index.ts"
import type { CommandContext } from "./context.ts"
import { CliError, exitCodes, usageError } from "./errors.ts"
import { closest } from "./suggest.ts"

/**
 * Lists the profiles that a name can stand for: without the user profiles that a repository
 * profile hides. What is wrong in the files goes to stderr.
 */
export function usableProfiles(context: CommandContext): Promise<readonly Profile[]> {
  return readProfiles(context.services.config, context.note)
}

/** The same, for what is not a command. `note` receives what is wrong in the files. */
export async function readProfiles(
  config: ConfigService,
  note: (line: string) => Promise<void>,
): Promise<readonly Profile[]> {
  const { value, problems } = await config.profiles.list()
  for (const problem of problems) {
    await note(`warning: ${problem.message}`)
  }
  return value.filter((profile) => findByName(value, profile.name)?.scope === profile.scope)
}

/** Finds a profile by name. An unknown name is a mistake in the command line. */
export async function findProfile(context: CommandContext, name: string): Promise<Profile> {
  const urlProblem =
    "This command takes the name of a saved profile, not a URL. Run postuisql profiles list to see the names."
  if (name.includes("://")) {
    throw usageError(urlProblem)
  }
  const profiles = await usableProfiles(context)
  if (findByName(profiles, name) === null && engineOfUrl(name) !== null) {
    throw usageError(urlProblem)
  }
  return chooseProfile(profiles, name)
}

/** Picks a profile by name. An unknown name is a usage error that lists the others. */
export function chooseProfile(profiles: readonly Profile[], name: string): Profile {
  const found = findByName(profiles, name)
  if (found !== null) {
    return found
  }
  const names = profiles.map((profile) => profile.name)
  if (names.length === 0) {
    throw usageError(
      `There is no usable profile "${name}", nor any other. Add one to .postuisql/profiles.toml, in the repository or in your home directory.`,
    )
  }
  const match = closest(name, names)
  const hint = match === undefined ? "" : ` Did you mean "${match}"?`
  throw usageError(
    `There is no usable profile "${name}".${hint} Available profiles: ${names.join(", ")}.`,
  )
}

/**
 * Connects to the server of a profile, gives the connection to `use`, then closes it. The password
 * is looked for and never asked. Any failure to connect ends the command with exit code 3, and a
 * refusal of ours with 4.
 */
export async function withConnection(
  context: CommandContext,
  profile: Profile,
  use: (connection: Connection) => Promise<void>,
): Promise<void> {
  const connection = await connect(context, profile)
  try {
    for (const warning of connection.warnings) {
      await context.note(`warning: ${warning}`)
    }
    await use(connection)
  } finally {
    await connection.close()
  }
}

/** The dialect of the server of a profile. */
export function dialectOf(profile: Profile): Dialect {
  return engineOf(targetOf(profile)).dialect
}

async function connect({ services }: CommandContext, profile: Profile): Promise<Connection> {
  const target = targetOf(profile)
  const found = hasPassword(target)
    ? await services.secrets.find(target, { scope: profile.scope, name: profile.name })
    : null
  try {
    return await services.connections.connect(target, found === null ? null : found.password)
  } catch (error) {
    // An engine refuses to open a profile that it could not keep read-only.
    throw isCancelled(error) || error instanceof RefusedError
      ? error
      : connectionFailure(error, profile, found)
  }
}

function rulesOf(profile: Profile): ProfileRules {
  return engineOf(targetOf(profile)).profile
}

/** What the place of a password is called: the keychain serves every engine. */
function placeOf({ source }: FoundPassword, rules: ProfileRules): string {
  return source === "keychain" ? "the system keychain" : rules.passwordPlace(source)
}

function connectionFailure(
  error: unknown,
  profile: Profile,
  found: FoundPassword | null,
): CliError {
  if (error instanceof ConnectionError && error.problem === "password-missing") {
    return new CliError(
      `The server asks for a password, and none was found for the profile "${profile.name}". ${rulesOf(profile).passwordHelp}`,
      exitCodes.connection,
    )
  }
  const message = error instanceof Error ? error.message : String(error)
  if (!(error instanceof ServerError)) {
    return new CliError(message, exitCodes.connection)
  }
  const isWrongPassword = error.problem === "wrong-password" && found !== null
  const origin = isWrongPassword
    ? ` The password came from ${placeOf(found, rulesOf(profile))}.`
    : ""
  return new CliError(
    `The server refused the connection: ${message}.${origin}`,
    exitCodes.connection,
  )
}
