import type { ConnectionTarget, FoundPassword, ScopedRef, SecretService } from "../core/index.ts"
import {
  type Keychain,
  linuxKeychain,
  macKeychain,
  SecretStoreError,
  windowsKeychain,
} from "./keychains.ts"
import { runTool, type ToolRunner } from "./run-tool.ts"

export { type SecretFailure, SecretStoreError } from "./keychains.ts"

/** Settings of `createSecretStore`. The optional ones default to this system. */
export type SecretStoreOptions = {
  /** Absolute path of the directory that holds `.postuisql/`, or null outside a repository. */
  repository: string | null
  /** Looks for a password where the programs of the engine of the target do. */
  findPassword: (target: ConnectionTarget) => Promise<FoundPassword | null>
  /** `ProfileRules.passwordElsewhere` of an engine, by its id. Absent for PostgreSQL. */
  passwordElsewhere: (engine: string | undefined) => string
  env?: Record<string, string | undefined>
  /** The name entries are filed under in the keychain. Tests use their own. */
  service?: string
  platform?: string
  run?: ToolRunner
}

const defaultRunner: ToolRunner = (command, args, input) => runTool(command, args, input)

function openKeychain(
  platform: string,
  run: ToolRunner,
  systemRoot: string | undefined,
): Keychain | null {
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

/**
 * Opens the keychain of this system. Nothing is run until the first operation.
 *
 * `get`, `set` and `remove` reject with a `SecretStoreError` when no keychain answers. `find`
 * skips such a keychain, and `status` says why.
 */
export function createSecretStore(options: SecretStoreOptions): SecretService {
  const platform = options.platform ?? process.platform
  const service = options.service ?? "PostuiSQL"
  const env = options.env ?? process.env
  const keychain = openKeychain(platform, options.run ?? defaultRunner, env.SystemRoot)

  function opened(): Keychain {
    if (keychain === null) {
      throw new SecretStoreError(
        "unavailable",
        "PostuiSQL has no keychain support on this system.",
        true,
      )
    }
    return keychain
  }

  /** The same error, which also says where else the password can be. */
  function advised(engine: string | undefined, error: unknown): unknown {
    return error instanceof SecretStoreError && error.hasOtherPlace
      ? new SecretStoreError(error.failure, `${error.message} ${options.passwordElsewhere(engine)}`)
      : error
  }

  // The path keeps two repositories with a profile of the same name apart. Without it, a
  // cloned repository could name its profile like another one and receive that password.
  function account(key: ScopedRef): string {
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

  async function savedPassword(key: ScopedRef): Promise<string | null> {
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
    async status(engine) {
      try {
        await opened().get(service, "availability check")
        return { available: true }
      } catch (error) {
        return { available: false, reason: reasonOf(advised(engine, error)) }
      }
    },
    async get(key, engine) {
      try {
        return await opened().get(service, account(key))
      } catch (error) {
        throw advised(engine, error)
      }
    },
    async set(key, secret, engine) {
      try {
        await opened().set(service, account(key), secret)
      } catch (error) {
        throw advised(engine, error)
      }
    },
    async remove(key, engine) {
      try {
        await opened().delete(service, account(key))
      } catch (error) {
        throw advised(engine, error)
      }
    },
    async find(target, key) {
      const saved = key === null ? null : await savedPassword(key)
      return saved === null
        ? await options.findPassword(target)
        : { password: saved, source: "keychain" }
    },
  }
}

function reasonOf(error: unknown): string {
  return error instanceof SecretStoreError
    ? error.message
    : "The system keychain could not be used."
}
