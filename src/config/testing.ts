// The stores of this folder on the engines of PostuiSQL and the passwords of PostgreSQL, for the
// tests that are about neither.
import type { ConfigService, ConnectionTarget, SecretService } from "../core/index.ts"
import { engines, engineWithId } from "../engines/index.ts"
import { findPassword } from "../engines/postgresql/passwords.ts"
import type { ConfigLocations } from "./paths.ts"
import * as profiles from "./profiles.ts"
import type { ToolRunner } from "./run-tool.ts"
import * as secrets from "./secrets.ts"
import * as service from "./service.ts"

export type { ProfileStore, ResolvedProfile } from "./profiles.ts"
export { SecretStoreError } from "./secrets.ts"

/** Settings of `createSecretStore`, with where the passwords of PostgreSQL are. */
export interface PostgresqlSecretStoreOptions {
  repository: string | null
  pgpass: (target: ConnectionTarget) => Promise<string | null>
  env?: Record<string, string | undefined>
  service?: string
  platform?: string
  run?: ToolRunner
}

/** `createSecretStore` for servers of PostgreSQL, which looks in `env` and in `pgpass`. */
export function createSecretStore(options: PostgresqlSecretStoreOptions): SecretService {
  const { repository, pgpass, env = process.env, platform, run } = options
  return secrets.createSecretStore({
    repository,
    findPassword: (target) => findPassword(target, { env, pgpass }),
    passwordElsewhere: (engine) => engineWithId(engine).profile.passwordElsewhere,
    env,
    service: options.service,
    platform,
    run,
  })
}

/** `createProfileStore` with the engines of PostuiSQL. */
export function createProfileStore(
  directories: profiles.ProfileDirectories,
): profiles.ProfileStore {
  return profiles.createProfileStore(directories, engines)
}

/** `createConfigService` with the engines of PostuiSQL. */
export function createConfigService(locations: ConfigLocations): ConfigService {
  return service.createConfigService(locations, engines)
}
