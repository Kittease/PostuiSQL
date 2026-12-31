// The store of passwords on those of PostgreSQL, for the tests that are not about engines.
import type { ConnectionTarget, SecretService } from "../core/index.ts"
import { findPassword } from "../engines/postgresql/passwords.ts"
import type { ToolRunner } from "./run-tool.ts"
import * as secrets from "./secrets.ts"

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
    env,
    service: options.service,
    platform,
    run,
  })
}
