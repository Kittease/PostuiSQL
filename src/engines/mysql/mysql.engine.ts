// MySQL, as the interface and the CLI know it. It opens no connection.
import type { Engine } from "../../core/index.ts"
import { mysqlAdmin } from "./admin.ts"
import { mysqlChanges } from "./changes.ts"
import { createProfileRules } from "./create-profile-rules.ts"
import { mysqlDialect } from "./dialect.ts"
import { readPlan } from "./explain.ts"
import { mysqlStructure } from "./structure.ts"
import { mysqlTypes } from "./types.ts"

/** The engine of the targets named `mysql`. */
export const mysqlEngine: Engine = {
  id: "mysql",
  name: "MySQL",
  capabilities: {
    schemas: true,
    // The databases of a server are its schemas: they are all listed at once.
    databases: false,
    readOnly: true,
    explain: "measure-reads",
    enforcesSizes: true,
  },
  profile: createProfileRules("mysql"),
  types: () => mysqlTypes(),
  dialect: mysqlDialect,
  describeServer: ({ version }) => `MySQL ${/^[\d.]+/.exec(version)?.[0] ?? version}`,
  rowSecurity: null,
  buildChanges: (changes, catalog) => mysqlChanges.buildChangeSet(changes, catalog),
  buildComparison: (statement, catalog) => mysqlChanges.buildComparison(statement, catalog),
  readPlan: (connection, sql, options) => readPlan(connection, sql, options),
  admin: mysqlAdmin,
  structure: mysqlStructure,
}
