// PostgreSQL, as the interface and the CLI know it. It opens no connection.
import type { Engine } from "../../core/index.ts"
import { postgresqlAdmin } from "./admin.ts"
import { buildChangeSet, buildComparison } from "./changes.ts"
import { postgresqlDialect } from "./dialect.ts"
import { readPlan } from "./explain-run.ts"
import { describeRowSecurity, policyConditions, policyStatement } from "./policies.ts"
import { postgresqlProfile } from "./profile-rules.ts"
import { postgresqlStructure } from "./structure.ts"
import { createTypeRegistry } from "./types.ts"

/** The engine of every target that names none. */
export const postgresqlEngine: Engine = {
  id: "postgresql",
  name: "PostgreSQL",
  capabilities: {
    schemas: true,
    databases: true,
    readOnly: true,
    explain: "measure",
    enforcesSizes: true,
  },
  profile: postgresqlProfile,
  types: (definitions) => createTypeRegistry(definitions),
  dialect: postgresqlDialect,
  describeServer: ({ version }) => `PostgreSQL ${version}`,
  rowSecurity: {
    state: describeRowSecurity,
    conditions: policyConditions,
    statement: policyStatement,
  },
  buildChanges: buildChangeSet,
  buildComparison,
  readPlan: (connection, sql, options) => readPlan(connection, sql, options),
  admin: postgresqlAdmin,
  structure: postgresqlStructure,
}
