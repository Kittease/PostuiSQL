// Reads what the interface is asked to open on the command line: a profile or a URL.
import { usageError } from "./cli/errors.ts"
import { chooseProfile, readProfiles } from "./cli/profile.ts"
import type { ConfigService } from "./core/index.ts"
import { parseConnectionString, resolveParams, type System } from "./pg/params.ts"
import type { UnsavedServer } from "./ui/session.ts"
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
 * Reads the URL of a server. What it leaves out comes from the `PG*` variables, as with `psql`,
 * except the password: `SecretService.find` looks for it, and tells where it was.
 */
export function serverOf(url: string, system?: System): UnsavedServer {
  try {
    const { options, warnings } = parseConnectionString(url)
    const params = resolveParams({ explicit: options }, system)
    const { host, port, database, user, sslMode, sslRootCert, readOnly } = params
    const { connectTimeout, applicationName, options: serverOptions } = params
    return {
      target: { host, port, database, user, sslMode, sslRootCert, readOnly },
      password: options.password === undefined ? null : options.password.reveal(),
      options: {
        timeoutMs: connectTimeout === undefined ? undefined : connectTimeout * 1000,
        applicationName,
        serverOptions,
      },
      warnings,
    }
  } catch (error) {
    throw usageError(error instanceof Error ? error.message : String(error))
  }
}
