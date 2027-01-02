// MariaDB, as the interface and the CLI know it. It shares most of its code with MySQL.
import type { Engine } from "../../core/index.ts"
import { mariadbAdmin } from "../mysql/admin.ts"
import { createProfileRules } from "../mysql/create-profile-rules.ts"
import { mariadbChanges } from "./changes.ts"
import { mariadbDialect } from "./dialect.ts"
import { readPlan } from "./explain.ts"
import { mariadbStructure } from "./structure.ts"
import { mariadbTypes } from "./types.ts"

/** The engine of the targets named `mariadb`. */
export const mariadbEngine: Engine = {
  id: "mariadb",
  name: "MariaDB",
  capabilities: {
    schemas: true,
    // The databases of a server are its schemas: they are all listed at once.
    databases: false,
    readOnly: true,
    explain: "measure-reads",
    enforcesSizes: true,
  },
  profile: createProfileRules("mariadb"),
  types: () => mariadbTypes(),
  dialect: mariadbDialect,
  // `11.8.10-MariaDB-ubu2404` has its name already.
  describeServer: ({ version }) => `MariaDB ${/^[\d.]+/.exec(version)?.[0] ?? version}`,
  rowSecurity: null,
  buildChanges: (changes, catalog) => mariadbChanges.buildChangeSet(changes, catalog),
  buildComparison: (statement, catalog) => mariadbChanges.buildComparison(statement, catalog),
  readPlan: (connection, sql, options) => readPlan(connection, sql, options),
  admin: mariadbAdmin,
  structure: mariadbStructure,
}
