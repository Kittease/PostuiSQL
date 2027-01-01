import { type Profile, targetOf } from "../../core/index.ts"
import { engineOf, isFile } from "../../engines/index.ts"
import { type Column, ownColumn, type Row } from "../../io/rows.ts"
import type { Command, OutputKey } from "../definition.ts"
import { findProfile, usableProfiles } from "../profile.ts"
import { textColumns } from "../rows.ts"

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

/** The last keys of both commands. Those of `profiles show` come before them. */
const lastKeys: readonly OutputKey[] = [
  {
    name: "engine",
    description:
      "The database system. When its databases are files, database is a path, and host, port, user and sslmode are null",
  },
  {
    name: "ssh",
    description:
      "The SSH server that leads to the host, or null. The host and the port are then those that it sees",
  },
]

const columns: readonly Column[] = [
  ...textColumns("name", "scope", "host"),
  ownColumn("port", "whole-number"),
  ...textColumns("database", "user", "sslmode"),
  ownColumn("read_only", "boolean"),
]

function rowOf(profile: Profile): Row {
  const { name, scope, host, port, database, user, sslMode, readOnly } = profile
  return isFile(targetOf(profile))
    ? [name, scope, null, null, database, null, null, String(readOnly)]
    : [name, scope, host, String(port), database, user, sslMode, String(readOnly)]
}

/** The values of `lastKeys`. */
function lastValuesOf(profile: Profile): Row {
  return [engineOf(targetOf(profile)).id, profile.ssh ?? null]
}

/** `postuisql profiles list`: the names that the other commands take. */
const profilesListCommand: Command = {
  name: "profiles list",
  summary: "List the saved profiles",
  output: [...output, ...lastKeys],
  examples: [
    {
      command: "postuisql profiles list",
      stdout: `name     scope  host       port  database  user  sslmode  read_only  engine      ssh
-------  -----  ---------  ----  --------  ----  -------  ---------  ----------  ----
shop     repo   localhost  5432  shop      ada   prefer   false      postgresql  NULL
shop-ro  repo   localhost  5432  shop      ada   prefer   true       postgresql  NULL`,
    },
  ],
  run: async (context) => {
    const profiles = await usableProfiles(context)
    const rows = context.rows([...columns, ...textColumns("engine", "ssh")])
    for (const profile of profiles) {
      await rows.row([...rowOf(profile), ...lastValuesOf(profile)])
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
    ...lastKeys,
  ],
  examples: [
    {
      command: "postuisql profiles show shop --format json",
      stdout:
        '[{"name":"shop","scope":"repo","host":"localhost","port":5432,"database":"shop","user":"ada","sslmode":"prefer","read_only":false,"sslrootcert":null,"engine":"postgresql","ssh":null}]',
    },
  ],
  run: async (context) => {
    const profile = await findProfile(context, context.input.required("name"))
    const rows = context.rows([...columns, ...textColumns("sslrootcert", "engine", "ssh")])
    await rows.row([...rowOf(profile), profile.sslRootCert, ...lastValuesOf(profile)])
    await rows.end()
  },
}

/** The commands about profiles. */
export const profilesCommands: readonly Command[] = [profilesListCommand, profilesShowCommand]
