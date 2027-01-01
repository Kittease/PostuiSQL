// Saved connections: `profiles.toml` in the user scope and in the repository scope.
import { readFileSync, statSync } from "node:fs"
import { isAbsolute, join, resolve } from "node:path"
import {
  type ConfigProblem,
  channelBindings,
  defaultEngineId,
  type Engine,
  endWithLineBreak,
  fileProfile,
  hasControlCharacter,
  isChannelBinding,
  isProfileHost,
  isSslMode,
  type Loaded,
  type Profile,
  type ProfileField,
  profileNameRule,
  profileOf,
  type Scope,
  type ScopedRef,
  type SslMode,
  serverTarget,
  sslModes,
} from "../core/index.ts"
import { isTunnelHost, readSshServer, sshServerRule } from "../ssh/server.ts"
import { writeConfigFile } from "./files.ts"
import { pathFromRepository, systemEnvironment } from "./paths.ts"
import { formatKey, isTable } from "./toml/format.ts"
import { lineOfKey } from "./toml/locate.ts"
import {
  nodeValue,
  parseTomlTree,
  type TableNode,
  TomlError,
  type TomlTable,
  type TomlValue,
  withoutMark,
} from "./toml/parse.ts"
import { patchToml, renameTomlKey } from "./toml/patch.ts"

/**
 * A profile to save, with the password the user typed, if any. A relative `sslRootCert` is saved
 * as it is and starts from the `.postuisql` directory of the profile, as does the relative path of a
 * file in `database`.
 */
export interface ProfileDraft extends Profile {
  readonly password?: string | null
}

/** What `save` wrote, and the password it left out. */
export interface SavedProfile {
  readonly profile: Profile
  /** To be kept in the system keychain. Null when the draft had none. Never log or print it. */
  readonly password: string | null
}

/** The profile that a name stands for. */
export interface ResolvedProfile {
  readonly profile: Profile
  /** The user profile hidden by a repository profile of the same name, or null. */
  readonly shadowed: Profile | null
}

/**
 * What was read from the files of both scopes. `value` has every profile that can be used, those of
 * the repository first, and `problems` says what was refused and why.
 *
 * A user profile is left out when the repository profile of that name is refused, so that a name
 * never leads to another server than the one the repository meant.
 */
export interface LoadedProfiles extends Loaded<readonly Profile[]> {
  /** One entry per name, with what it hides. `findByName` picks the same profiles. */
  readonly resolved: readonly ResolvedProfile[]
}

/**
 * Reads and writes the saved profiles. It is the `ScopedStore` of `ConfigService`, except that
 * `save` also returns the password. The keychain is left to the caller, also after `rename` and
 * `remove`.
 */
export interface ProfileStore {
  /** Never rejects because of the content of the files: see `problems`. */
  list(): Promise<LoadedProfiles>
  /**
   * Adds the profile, as `save` does. Rejects when its name is taken in its scope, also by a profile
   * that is refused because of a mistake.
   */
  create(draft: ProfileDraft): Promise<SavedProfile>
  /**
   * Creates the profile, or replaces the one with the same scope and name. The password is not
   * written: it is returned, to be put in the keychain. Rejects when a value is not valid.
   */
  save(draft: ProfileDraft): Promise<SavedProfile>
  /** Rejects when the profile does not exist or when the new name is taken in its scope. */
  rename(profile: ScopedRef, name: string): Promise<void>
  /** Does nothing when the profile does not exist. */
  remove(profile: ScopedRef): Promise<void>
}

/** The `.postuisql` directory of each scope. They may not exist yet. */
export interface ProfileDirectories {
  readonly user: string
  /** Null in the home directory, which only has a user scope. */
  readonly repo: string | null
}

/** A value that is not valid. The message starts with the key and never shows the value. */
interface Fault {
  path: string[]
  message: string
}

/** The keys of what a profile can say about its server. A password has none: it is never in a file. */
const keysOfField: Readonly<Record<ProfileField, readonly string[]>> = {
  host: ["host"],
  port: ["port"],
  database: ["database"],
  user: ["user"],
  password: [],
  sslMode: ["sslmode", "sslrootcert"],
  channelBinding: ["channel_binding"],
  allowCleartextPassword: ["allow_cleartext_password"],
  ssh: ["ssh"],
  path: ["path"],
}

/** The keys of a profile of an engine, without `engine`, which PostgreSQL does without. */
function keysOf({ profile }: Engine): readonly string[] {
  return [...profile.fields.flatMap((field) => keysOfField[field]), "read_only"]
}

const passwordKey = /^(pg)?pass(word|wd)?$|^pwd$/i
const passwordLine = /(^|[^A-Za-z0-9_-])((pg)?pass(word|wd)?|pwd)["']?\s*=/i
const passwordRule =
  "is not allowed, because passwords are never kept in a file. Remove it: PostuiSQL asks for the password and can save it in the system keychain."

/**
 * Opens the profiles of both scopes. The files are read again by every operation.
 *
 * @param engines those that a profile can be of. One of another engine is refused.
 */
export function createProfileStore(
  directories: ProfileDirectories,
  engines: readonly Engine[],
): ProfileStore {
  function directoryOf(scope: Scope): string {
    const directory = scope === "repo" ? directories.repo : directories.user
    if (directory === null) {
      throw new Error(
        "There is no repository in the home directory. Save the profile for yourself only, or open PostuiSQL in the directory of a project.",
      )
    }
    return directory
  }

  function write(scope: Scope, file: string, before: string, after: string): void {
    if (after !== before) {
      writeConfigFile(file, endWithLineBreak(after), scope)
    }
  }

  function put(draft: ProfileDraft, isNew: boolean): SavedProfile {
    const { scope, name } = draft
    const directory = directoryOf(scope)
    const file = join(directory, "profiles.toml")
    const text = readText(file) ?? ""
    const values = tableOf(parseFile(text, file))
    const profiles = profilesIn(values, file)
    const current = Object.hasOwn(profiles, name) ? profiles[name] : undefined
    if (isNew && current !== undefined) {
      throw new Error(`${file} already has a profile named ${name}. Choose another name.`)
    }
    const table = toTable(draft, isTable(current) ? current : null, directory, engines)
    const faults: Fault[] = []
    const profile = readProfile({ scope, name }, table, directory, engines, faults)
    if (profile === null) {
      throw new Error(faults.map((fault) => fault.message).join("\n"))
    }
    // Not a spread with a new key: scriptc then stops compiling `TomlValue` to static code.
    profiles[name] = table
    values.profiles = profiles
    write(scope, file, text, patchToml(text, values, file))
    return { profile, password: draft.password || null }
  }

  return {
    async list() {
      const repo =
        directories.repo === null ? emptyScope() : readScope("repo", directories.repo, engines)
      const user = readScope("user", directories.user, engines)
      const refused = repo.names.filter((name) => findIn(repo.profiles, name) === null)
      const profiles = user.profiles.filter((profile) => !refused.includes(profile.name))
      const resolved: ResolvedProfile[] = repo.profiles.map((profile) => ({
        profile,
        shadowed: findIn(profiles, profile.name),
      }))
      for (const profile of profiles) {
        if (findIn(repo.profiles, profile.name) === null) {
          resolved.push({ profile, shadowed: null })
        }
      }
      return {
        value: [...repo.profiles, ...profiles],
        resolved,
        problems: [...repo.problems, ...user.problems],
      }
    },

    create: async (draft) => put(draft, true),

    save: async (draft) => put(draft, false),

    async rename(profile, name) {
      const file = join(directoryOf(profile.scope), "profiles.toml")
      const rule = profileNameRule(name)
      if (rule !== null) {
        throw new Error(`${formatKey(["profiles", name])} ${rule}`)
      }
      const text = readText(file) ?? ""
      parseFile(text, file)
      write(profile.scope, file, text, renameTomlKey(text, ["profiles", profile.name], name, file))
    },

    async remove(profile) {
      const file = join(directoryOf(profile.scope), "profiles.toml")
      const text = readText(file)
      if (text === null) {
        return
      }
      const values = tableOf(parseFile(text, file))
      const profiles = profilesIn(values, file)
      if (!Object.hasOwn(profiles, profile.name)) {
        return
      }
      delete profiles[profile.name]
      if (Object.keys(profiles).length === 0) {
        delete values.profiles
      }
      write(profile.scope, file, text, patchToml(text, values, file))
    },
  }
}

/** The content of one file. */
interface ScopeContent {
  profiles: Profile[]
  /** The names of all its profiles, including the refused ones. */
  names: string[]
  problems: ConfigProblem[]
}

function emptyScope(): ScopeContent {
  return { profiles: [], names: [], problems: [] }
}

function findIn(profiles: Profile[], name: string): Profile | null {
  return profiles.find((profile) => profile.name === name) ?? null
}

/** Reads the profiles of one scope. Whatever is wrong becomes a problem. */
function readScope(scope: Scope, directory: string, engines: readonly Engine[]): ScopeContent {
  const content = emptyScope()
  const file = join(directory, "profiles.toml")
  let text: string
  let tree: TableNode
  try {
    text = readText(file) ?? ""
    tree = parseFile(text, file)
  } catch (error) {
    const line = error instanceof TomlError ? error.line : null
    const message = error instanceof Error ? error.message : String(error)
    content.problems.push({ file, line, key: null, message })
    return content
  }

  const faults: Fault[] = []
  const values = tableOf(tree)
  for (const key of Object.keys(values)) {
    if (key !== "profiles") {
      const rule = passwordKey.test(key)
        ? passwordRule
        : "is not used in this file. Write each profile under [profiles.<name>]."
      faults.push({ path: [key], message: `${formatKey([key])} ${rule}` })
    }
  }
  const { profiles } = values
  if (isTable(profiles)) {
    for (const [name, value] of Object.entries(profiles)) {
      const profile = readProfile({ scope, name }, value, directory, engines, faults)
      content.names.push(name)
      if (profile !== null) {
        content.profiles.push(profile)
      }
    }
  } else if (profiles !== undefined) {
    faults.push({ path: ["profiles"], message: notATable })
  }

  const source = withoutMark(text)
  for (const { path, message } of faults) {
    const line = lineOfKey(source, tree, path)
    const place = line === null ? file : `${file}:${line}`
    content.problems.push({ file, line, key: formatKey(path), message: `${place}: ${message}` })
  }
  return content
}

const notATable = "profiles must hold tables. Write each profile under [profiles.<name>]."

/** Checks one profile. Returns null, and adds to `faults`, when something is wrong. */
function readProfile(
  { scope, name }: ScopedRef,
  value: TomlValue,
  directory: string,
  engines: readonly Engine[],
  faults: Fault[],
): Profile | null {
  const count = faults.length
  const refuse = (path: string[], rule: string) => {
    faults.push({ path, message: `${formatKey(path)} ${rule}` })
  }
  const path = ["profiles", name]
  if (!isTable(value)) {
    refuse(
      path,
      passwordKey.test(name)
        ? passwordRule
        : "must be a table. Write its keys under [profiles.<name>].",
    )
    return null
  }
  const rule = profileNameRule(name)
  if (rule !== null) {
    refuse(path, rule)
  }
  const text = (key: string, isRequired: boolean): string | null => {
    const field = value[key]
    if (field === undefined) {
      if (isRequired) {
        refuse([...path, key], "is missing. Add it to the profile.")
      }
      return null
    }
    if (typeof field !== "string" || field === "" || hasControlCharacter(field)) {
      refuse([...path, key], "must be text in quotes, not empty and without control characters.")
      return null
    }
    return field
  }

  // The rest of a profile means nothing without its engine: only a password is still refused.
  const id = value.engine === undefined ? defaultEngineId : text("engine", false)
  const engine = engines.find((one) => one.id === id)
  if (engine === undefined && id !== null) {
    const known = engines.map((one) => one.id).sort()
    refuse(
      [...path, "engine"],
      `is not an engine that this version of PostuiSQL knows. Use one of these: ${known.join(", ")}.`,
    )
  }
  // An ignored typo in `read_only` or `sslmode` would silently make a connection less safe.
  const keys = engine === undefined ? null : keysOf(engine)
  for (const key of Object.keys(value)) {
    if (passwordKey.test(key)) {
      refuse([...path, key], passwordRule)
    } else if (key === "ssh" && engine !== undefined && engine.profile.files !== null) {
      refuse(
        [...path, key],
        `has no use here, because a ${engine.name} file is opened on this machine. Run postuisql on the server that has the file, or copy it.`,
      )
    } else if (keys !== null && key !== "engine" && !keys.includes(key)) {
      refuse([...path, key], `is not a key of a profile. Use ${keys.join(", ")}.`)
    }
  }
  if (engine === undefined) {
    return null
  }
  const flag = (key: string): boolean => {
    const field = value[key] ?? false
    if (typeof field !== "boolean") {
      refuse([...path, key], "must be true or false, without quotes.")
      return false
    }
    return field
  }

  const { files } = engine.profile
  if (files !== null) {
    const written = text("path", true)
    const readOnly = flag("read_only")
    return written === null || faults.length > count
      ? null
      : fileProfile({ scope, name }, engine.id, files.resolve(written, directory), readOnly)
  }

  const host = text("host", true)
  if (host !== null && !isProfileHost(host)) {
    refuse(
      [...path, "host"],
      "must be one host name, an IP address without brackets, or the absolute path of a socket directory. The port has its own key.",
    )
  }
  const ssh = text("ssh", false)
  if (ssh !== null && readSshServer(ssh) === null) {
    refuse([...path, "ssh"], sshServerRule)
  }
  // `ssh` also takes the host. One that no profile can have is refused above.
  if (ssh !== null && host !== null && isProfileHost(host) && !isTunnelHost(host)) {
    if (host.startsWith("/")) {
      refuse(
        [...path, "ssh"],
        "cannot be used with a host that is a path, because a Unix socket is on this machine. Write the host as the SSH server sees it, such as localhost, or remove ssh.",
      )
    } else {
      refuse(
        [...path, "host"],
        "must be a name made of letters, digits, dots, hyphens and underscores, or an IP address, when the profile has ssh.",
      )
    }
  }
  const database = text("database", true)
  const user = text("user", true)

  const port = value.port ?? engine.profile.defaultPort
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
    refuse([...path, "port"], "must be a whole number from 1 to 65535, without quotes.")
  }
  const readOnly = flag("read_only")
  const allowCleartextPassword =
    engine.profile.fields.includes("allowCleartextPassword") && flag("allow_cleartext_password")

  const certificate = text("sslrootcert", false)
  const mode = value.sslmode ?? defaultSslMode(certificate)
  const sslMode = typeof mode === "string" && isSslMode(mode) ? mode : undefined
  if (sslMode === undefined) {
    refuse([...path, "sslmode"], `must be one of ${sslModes.join(", ")}, in quotes.`)
  } else if (certificate === "system" && sslMode !== "verify-full") {
    refuse([...path, "sslmode"], 'must be "verify-full" when sslrootcert is "system".')
  }
  const binding = value.channel_binding
  const channelBinding = typeof binding === "string" && isChannelBinding(binding) ? binding : null
  // The key of an engine that does not have it is refused above.
  if (binding !== undefined && channelBinding === null) {
    refuse([...path, "channel_binding"], `must be one of ${channelBindings.join(", ")}, in quotes.`)
  }

  if (
    faults.length > count ||
    host === null ||
    database === null ||
    user === null ||
    sslMode === undefined ||
    typeof port !== "number"
  ) {
    return null
  }
  const sslRootCert = certificate === null ? null : certificatePath(certificate, directory)
  const target = serverTarget(
    { host, port, database, user, sslMode, sslRootCert, readOnly },
    engine.id === defaultEngineId ? null : engine.id,
    allowCleartextPassword,
    channelBinding,
    ssh,
  )
  return profileOf({ scope, name }, target)
}

/** Returns the lines to write for a profile. `current` is what the file already says about it. */
function toTable(
  profile: Profile,
  current: TomlTable | null,
  directory: string,
  engines: readonly Engine[],
): TomlTable {
  const table: TomlTable = {}
  const engine = profile.engine ?? defaultEngineId
  // Never added for PostgreSQL, and kept when the file already says it.
  if (engine !== defaultEngineId || current?.engine === engine) {
    table.engine = engine
  }
  const known = engines.find(({ id }) => id === engine)
  const keys = known === undefined ? null : keysOf(known)
  // A default is written in a new profile, but not added to one that does without it.
  const add = (key: string, value: TomlValue, byDefault: TomlValue | null) => {
    const isKept = current === null || Object.hasOwn(current, key) || value !== byDefault
    if (isKept && (keys === null || keys.includes(key))) {
      table[key] = value
    }
  }
  const certificate = writtenCertificate(
    profile.sslMode,
    profile.sslRootCert,
    current?.sslrootcert,
    directory,
  )
  add("host", profile.host, null)
  add("port", profile.port, known?.profile.defaultPort ?? null)
  add("database", profile.database, null)
  const path = writtenPath(profile.scope, profile.database, current?.path, directory, known)
  add("path", path, null)
  add("user", profile.user, null)
  add("sslmode", profile.sslMode, defaultSslMode(certificate))
  if (certificate !== null) {
    add("sslrootcert", certificate, null)
  }
  // These two are only written where they were chosen: nobody should find them in a profile that does
  // not need them.
  if (profile.channelBinding !== undefined || current?.channel_binding !== undefined) {
    add("channel_binding", profile.channelBinding ?? channelBindings[0], null)
  }
  if (profile.allowCleartextPassword === true || current?.allow_cleartext_password !== undefined) {
    add("allow_cleartext_password", profile.allowCleartextPassword === true, null)
  }
  if (profile.ssh !== undefined) {
    add("ssh", profile.ssh, null)
  }
  add("read_only", profile.readOnly, false)
  return table
}

/**
 * Returns the `sslrootcert` to write, or null for none. Reading made paths absolute, so what the
 * file says is kept when it still means the same.
 */
function writtenCertificate(
  sslMode: SslMode,
  sslRootCert: string | null,
  written: TomlValue | undefined,
  directory: string,
): string | null {
  if (typeof written !== "string" || certificatePath(written, directory) !== sslRootCert) {
    return sslRootCert
  }
  // `system` is refused with a weaker mode, which does not need it.
  return written === "system" && sslMode !== "verify-full" ? null : written
}

/**
 * Returns the `path` to write. What the file says is kept when it still means the same. A file of the
 * repository is written from its `.postuisql` directory, since the repository is elsewhere on the
 * machine of each person who shares the profile.
 */
function writtenPath(
  scope: Scope,
  database: string,
  written: TomlValue | undefined,
  directory: string,
  engine: Engine | undefined,
): string {
  const files = engine?.profile.files ?? null
  if (files === null) {
    return database
  }
  if (typeof written === "string" && files.resolve(written, directory) === database) {
    return written
  }
  if (scope !== "repo" || !isAbsolute(database)) {
    return database
  }
  const shared = pathFromRepository(systemEnvironment(), directory, database) ?? database
  // Alone at the start, `~` is the home directory.
  return shared.startsWith("~") ? `./${shared}` : shared
}

/** `prefer`, except that the authorities of the system only make sense with a full check. */
function defaultSslMode(certificate: string | null): SslMode {
  return certificate === "system" ? "verify-full" : "prefer"
}

/** Makes a path absolute. `system` is not a path, but the authorities of the system. */
function certificatePath(certificate: string, directory: string): string {
  return certificate === "system" ? certificate : resolve(directory, certificate)
}

/** Reads a file, or returns null when it does not exist. */
function readText(file: string): string | null {
  let bytes: Buffer
  try {
    if (statSync(file, { throwIfNoEntry: false }) === undefined) {
      return null
    }
    bytes = readFileSync(file)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`Could not read ${file}: ${reason}`, { cause: error })
  }
  const text = bytes.toString("utf8")
  // Saving would replace the characters that could not be read, also in the other profiles.
  if (!Buffer.from(text, "utf8").equals(bytes)) {
    throw new Error(`${file} is not UTF-8 text. Save it again with that encoding.`)
  }
  return text
}

/** Reads the TOML of a file. Its errors never show a password. */
function parseFile(text: string, file: string): TableNode {
  const source = withoutMark(text)
  try {
    return parseTomlTree(source, file)
  } catch (error) {
    // The message may quote the wrong word, which is the password in `password = secret`.
    if (error instanceof TomlError) {
      const line = source.split("\n")[error.line - 1] ?? ""
      if (passwordLine.test(line)) {
        throw new TomlError(`The password here ${passwordRule}`, file, error.line, error.column)
      }
    }
    throw error
  }
}

function tableOf(tree: TableNode): TomlTable {
  const values = nodeValue(tree)
  return isTable(values) ? values : {}
}

/** Returns the `profiles` table of a file, empty when there is none. */
function profilesIn(values: TomlTable, file: string): TomlTable {
  const profiles = values.profiles ?? {}
  if (!isTable(profiles)) {
    throw new Error(`${file}: ${notATable}`)
  }
  return profiles
}
