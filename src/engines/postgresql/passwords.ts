// Where the programs of PostgreSQL find a password: `PGPASSWORD`, then the pgpass file.
import type { ConnectionTarget, FoundPassword } from "../../core/index.ts"
import { currentSystem } from "../../pg/params.ts"
import { readPgpass } from "../../pg/pgpass.ts"

/** Where to look. */
export interface PasswordPlaces {
  readonly env: Readonly<Record<string, string | undefined>>
  /** Looks a target up in the pgpass file. */
  readonly pgpass: (target: ConnectionTarget) => Promise<string | null>
}

/** Looks for the password of a server of PostgreSQL. Never call it for one of another engine. */
export async function findPassword(
  target: ConnectionTarget,
  { env, pgpass }: PasswordPlaces,
): Promise<FoundPassword | null> {
  // Like libpq, an empty variable counts as unset.
  const fromEnvironment = env.PGPASSWORD
  if (fromEnvironment !== undefined && fromEnvironment !== "") {
    return { password: fromEnvironment, source: "environment" }
  }
  const fromFile = await pgpass(target)
  return fromFile === null ? null : { password: fromFile, source: "pgpass" }
}

/**
 * The environment and the pgpass file of this machine.
 *
 * @param warn receives why a pgpass file was ignored.
 */
export function systemPasswordPlaces(warn: (message: string) => void): PasswordPlaces {
  const system = currentSystem()
  return {
    env: system.env,
    pgpass: async ({ host, port, database, user, ssh }) => {
      const { password, warning } = readPgpass({ host, port, database, user, ssh }, system)
      if (warning !== undefined) {
        warn(warning)
      }
      return password === undefined ? null : password.reveal()
    },
  }
}
