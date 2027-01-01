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

/** The last key of both commands. Those of `profiles show` come before it. */
const engineKey: OutputKey = {
  name: "engine",
  description:
    "The database system, always in the last key. When its databases are files, database is a path, and host, port, user and sslmode are null",
}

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

function engineIdOf(profile: Profile): string {
  return engineOf(targetOf(profile)).id
}

/** `postuisql profiles list`: the names that the other commands take. */
const profilesListCommand: Command = {
  name: "profiles list",
  summary: "List the saved profiles",
  output: [...output, engineKey],
  examples: [
    {
      command: "postuisql profiles list",
      stdout: `name     scope  host       port  database  user  sslmode  read_only  engine
-------  -----  ---------  ----  --------  ----  -------  ---------  ----------
shop     repo   localhost  5432  shop      ada   prefer   false      postgresql
shop-ro  repo   localhost  5432  shop      ada   prefer   true       postgresql`,
    },
  ],
  run: async (context) => {
    const profiles = await usableProfiles(context)
    const rows = context.rows([...columns, ...textColumns("engine")])
    for (const profile of profiles) {
      await rows.row([...rowOf(profile), engineIdOf(profile)])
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
    engineKey,
  ],
  examples: [
    {
      command: "postuisql profiles show shop --format json",
      stdout:
        '[{"name":"shop","scope":"repo","host":"localhost","port":5432,"database":"shop","user":"ada","sslmode":"prefer","read_only":false,"sslrootcert":null,"engine":"postgresql"}]',
    },
  ],
  run: async (context) => {
    const profile = await findProfile(context, context.input.required("name"))
    const rows = context.rows([...columns, ...textColumns("sslrootcert", "engine")])
    await rows.row([...rowOf(profile), profile.sslRootCert, engineIdOf(profile)])
    await rows.end()
  },
}

/** The commands about profiles. */
export const profilesCommands: readonly Command[] = [profilesListCommand, profilesShowCommand]
