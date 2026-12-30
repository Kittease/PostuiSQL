import type { Profile } from "../../core/index.ts"
import type { Column, Row } from "../../io/rows.ts"
import { boolOid } from "../../io/types.ts"
import type { Command, OutputKey } from "../definition.ts"
import { findProfile, usableProfiles } from "../profile.ts"
import { integerOid, textColumns } from "../rows.ts"

const output: readonly OutputKey[] = [
  { name: "name", description: "What the other commands call it" },
  { name: "scope", description: "Where it is saved: repo (shared) or user" },
  { name: "host", description: "The host, or the directory of a Unix socket" },
  { name: "port", description: "The port" },
  { name: "database", description: "The database" },
  { name: "user", description: "The role that logs in" },
  { name: "sslmode", description: "How the connection is encrypted, as for libpq" },
  { name: "read_only", description: "Whether every write is refused" },
]

const columns: readonly Column[] = [
  ...textColumns("name", "scope", "host"),
  { name: "port", typeOid: integerOid },
  ...textColumns("database", "user", "sslmode"),
  { name: "read_only", typeOid: boolOid },
]

function rowOf(profile: Profile): Row {
  return [
    profile.name,
    profile.scope,
    profile.host,
    String(profile.port),
    profile.database,
    profile.user,
    profile.sslMode,
    String(profile.readOnly),
  ]
}

/** `postuisql profiles list`: the names that the other commands take. */
const profilesListCommand: Command = {
  name: "profiles list",
  summary: "List the saved profiles",
  output,
  examples: [
    {
      command: "postuisql profiles list",
      stdout: `name     scope  host       port  database  user  sslmode  read_only
-------  -----  ---------  ----  --------  ----  -------  ---------
shop     repo   localhost  5432  shop      ada   prefer   false
shop-ro  repo   localhost  5432  shop      ada   prefer   true`,
    },
  ],
  run: async (context) => {
    const profiles = await usableProfiles(context)
    const rows = context.rows(columns)
    for (const profile of profiles) {
      await rows.row(rowOf(profile))
    }
    await rows.end()
  },
}

/** `postuisql profiles show`: one profile. No profile holds a password, so none can be shown. */
const profilesShowCommand: Command = {
  name: "profiles show",
  summary: "Show a saved profile, without its password",
  arguments: [{ name: "name", description: "The name of the profile" }],
  output: [
    ...output,
    { name: "sslrootcert", description: "The certificate authorities to trust, or null" },
  ],
  examples: [
    {
      command: "postuisql profiles show shop --format json",
      stdout:
        '[{"name":"shop","scope":"repo","host":"localhost","port":5432,"database":"shop","user":"ada","sslmode":"prefer","read_only":false,"sslrootcert":null}]',
    },
  ],
  run: async (context) => {
    const profile = await findProfile(context, context.input.required("name"))
    const rows = context.rows([...columns, ...textColumns("sslrootcert")])
    await rows.row([...rowOf(profile), profile.sslRootCert])
    await rows.end()
  },
}

/** The commands about profiles. */
export const profilesCommands: readonly Command[] = [profilesListCommand, profilesShowCommand]
