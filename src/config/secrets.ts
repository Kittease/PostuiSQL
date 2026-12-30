import {
  type Keychain,
  linuxKeychain,
  macKeychain,
  SecretStoreError,
  windowsKeychain,
} from "./keychains.ts"
import { runTool, type ToolRunner } from "./run-tool.ts"

export { type SecretFailure, SecretStoreError } from "./keychains.ts"

// These types have the shape of `SecretService` and `ScopedRef` in `src/core`, so that the
// store can be used as `Services.secrets` as it is.

/** The profile a password belongs to. The same name may exist in both scopes. */
export type SecretKey = {
  readonly scope: "user" | "repo"
  readonly name: string
}

/** The parts of a connection that a pgpass file is searched by. */
export type PasswordTarget = {
  readonly host: string
  readonly port: number
  readonly database: string
  readonly user: string
}

/** A password found without asking the user. Never log, print or save it. */
export type FoundPassword = {
  readonly password: string
  readonly source: "keychain" | "environment" | "pgpass"
}

/** Whether the system keychain can be used, with a sentence for the user when it cannot. */
export type SecretStoreStatus = { available: true } | { available: false; reason: string }

/** Passwords of saved profiles, kept in the system keychain and nowhere else. */
export type SecretStore = {
  /** Asks the keychain a harmless question to find out whether it answers. Never rejects. */
  status(): Promise<SecretStoreStatus>
  /** The saved password, or null. Rejects with a `SecretStoreError` when nothing answers. */
  get(key: SecretKey): Promise<string | null>
  /** Saves or replaces a password. */
  set(key: SecretKey, secret: string): Promise<void>
  /** Forgets a password. Does nothing when there is none. */
  remove(key: SecretKey): Promise<void>
  /**
   * Looks in the keychain, then `PGPASSWORD`, then the pgpass file. Null means the user has to
   * be asked. A keychain that does not answer is skipped: `status` says why.
   *
   * @param key null for a connection that is not saved, which skips the keychain.
   */
  find(target: PasswordTarget, key: SecretKey | null): Promise<FoundPassword | null>
}

/** Settings of `createSecretStore`. The optional ones default to this system. */
export type SecretStoreOptions = {
  /** Absolute path of the directory that holds `.postuisql/`, or null outside a repository. */
  repository: string | null
  /** Looks a connection up in the pgpass file. */
  pgpass: (target: PasswordTarget) => Promise<string | null>
  env?: Record<string, string | undefined>
  /** The name entries are filed under in the keychain. Tests use their own. */
  service?: string
  platform?: string
  run?: ToolRunner
}

const defaultRunner: ToolRunner = (command, args, input) => runTool(command, args, input)

function openKeychain(platform: string, run: ToolRunner, systemRoot: string): Keychain | null {
  switch (platform) {
    case "darwin":
      return macKeychain(run)
    case "linux":
      return linuxKeychain(run)
    case "win32":
      return windowsKeychain(run, systemRoot)
    default:
      return null
  }
}

function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if (code < 32 || code === 127) {
      return true
    }
  }
  return false
}

/** Opens the keychain of this system. Nothing is run until the first operation. */
export function createSecretStore(options: SecretStoreOptions): SecretStore {
  const platform = options.platform ?? process.platform
  const service = options.service ?? "PostuiSQL"
  const env = options.env ?? process.env
  const systemRoot = env.SystemRoot ?? "C:\\Windows"
  const keychain = openKeychain(platform, options.run ?? defaultRunner, systemRoot)

  function opened(): Keychain {
    if (keychain === null) {
      throw new SecretStoreError(
        "unavailable",
        "PostuiSQL has no keychain support on this system. You can use PGPASSWORD or a pgpass file instead.",
      )
    }
    return keychain
  }

  // The path keeps two repositories with a profile of the same name apart. Without it, a
  // cloned repository could name its profile like another one and receive that password.
  function account(key: SecretKey): string {
    if (key.scope === "repo" && options.repository === null) {
      throw new SecretStoreError("invalid", "A repository profile needs a repository.")
    }
    const name =
      key.scope === "repo" ? `repo:${options.repository}/${key.name}` : `user/${key.name}`
    if (hasControlCharacter(name)) {
      throw new SecretStoreError(
        "invalid",
        "The password cannot be kept in the keychain because the profile name or its path contains a control character.",
      )
    }
    return name
  }

  async function savedPassword(key: SecretKey): Promise<string | null> {
    try {
      return await opened().get(service, account(key))
    } catch (error) {
      if (error instanceof SecretStoreError) {
        return null
      }
      throw error
    }
  }

  return {
    async status() {
      try {
        await opened().get(service, "availability check")
        return { available: true }
      } catch (error) {
        return { available: false, reason: reasonOf(error) }
      }
    },
    async get(key) {
      return await opened().get(service, account(key))
    },
    async set(key, secret) {
      await opened().set(service, account(key), secret)
    },
    async remove(key) {
      await opened().delete(service, account(key))
    },
    async find(target, key) {
      const saved = key === null ? null : await savedPassword(key)
      if (saved !== null) {
        return { password: saved, source: "keychain" }
      }
      // Like libpq, an empty variable counts as unset.
      const fromEnvironment = env.PGPASSWORD
      if (fromEnvironment !== undefined && fromEnvironment !== "") {
        return { password: fromEnvironment, source: "environment" }
      }
      const fromFile = await options.pgpass(target)
      return fromFile === null ? null : { password: fromFile, source: "pgpass" }
    },
  }
}

function reasonOf(error: unknown): string {
  return error instanceof SecretStoreError
    ? error.message
    : "The system keychain could not be used."
}
