// How a server of PostgreSQL is described in a profile, in its form and in a URL.
import {
  type ProfileRules,
  type System,
  serverTarget,
  type UnsavedServer,
  type UrlFields,
} from "../../core/index.ts"
import { parseConnectionString, resolveParams } from "../../pg/params.ts"

const defaultPort = 5432

/** What the URL leaves out comes from the `PG*` variables, as with `psql`, except the password. */
function readUrl(url: string, system?: System): UnsavedServer {
  const { options, warnings } = parseConnectionString(url)
  const params = resolveParams({ explicit: options }, system)
  const { host, port, database, user, sslMode, sslRootCert, readOnly } = params
  const { connectTimeout, applicationName, options: serverOptions } = params
  return {
    target: serverTarget(
      { host, port, database, user, sslMode, sslRootCert, readOnly },
      null,
      false,
      params.channelBinding ?? null,
      null,
    ),
    password: options.password ?? null,
    options: {
      timeoutMs: connectTimeout === undefined ? undefined : connectTimeout * 1000,
      applicationName,
      serverOptions,
    },
    warnings,
  }
}

/** What the URL leaves out has the default of libpq. */
function readUrlFields(url: string, userByDefault: string): UrlFields {
  const { options, warnings } = parseConnectionString(url)
  const user = options.user ?? userByDefault
  return {
    host: options.host ?? "localhost",
    port: options.port ?? defaultPort,
    database: options.database ?? user,
    user,
    password: options.password ?? null,
    sslMode: options.sslMode ?? (options.sslRootCert === "system" ? "verify-full" : "prefer"),
    sslRootCert: options.sslRootCert ?? null,
    channelBinding: options.channelBinding,
    left: [
      options.applicationName === undefined ? "" : "application_name",
      options.connectTimeout === undefined ? "" : "connect_timeout",
      options.options === undefined ? "" : "options",
    ].filter((option) => option !== ""),
    warnings,
  }
}

/** The rules of `postgresqlEngine`. */
export const postgresqlProfile: ProfileRules = {
  fields: ["host", "port", "database", "user", "password", "sslMode", "channelBinding", "ssh"],
  defaultPort,
  urlSchemes: ["postgres", "postgresql"],
  files: null,
  readUrl: (url, system) => readUrl(url, system),
  readUrlFields,
  passwordHelp:
    "PostuiSQL looks in the system keychain, in PGPASSWORD, then in the pgpass file. Set PGPASSWORD, or add a line host:port:database:user:password to the pgpass file.",
  passwordElsewhere: "You can use PGPASSWORD or a pgpass file instead.",
  passwordPlace: (source) => (source === "environment" ? "PGPASSWORD" : "the pgpass file"),
}
