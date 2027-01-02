// SQLite, as the interface and the CLI know it. It opens no file, and never loads `node:sqlite`: only
// the process that holds the file does.
import type { Engine } from "../../core/index.ts"
import { sqliteAdmin } from "./admin.ts"
import { buildChangeSet, buildComparison } from "./changes.ts"
import { sqliteDialect } from "./dialect.ts"
import { readPlan } from "./explain.ts"
import { sqliteId, sqliteProfile } from "./profile-rules.ts"
import { sqliteStructure } from "./structure.ts"
import { createTypeRegistry } from "./types.ts"

/** The engine of the targets that `fileTarget` makes for it. */
export const sqliteEngine: Engine = {
  id: sqliteId,
  name: "SQLite",
  capabilities: {
    schemas: true,
    databases: false,
    readOnly: true,
    explain: "plan",
    enforcesSizes: false,
  },
  profile: sqliteProfile,
  types: (definitions) => createTypeRegistry(definitions),
  dialect: sqliteDialect,
  describeServer: ({ version }) => `SQLite ${version}`,
  rowSecurity: null,
  buildChanges: buildChangeSet,
  buildComparison,
  readPlan: (connection, sql, options) => readPlan(connection, sql, options),
  admin: sqliteAdmin,
  structure: sqliteStructure,
}
