import type { AdminRules } from "../admin.ts"

/** The admin queries of an engine that does not exist: it has sizes, and neither roles nor sessions. */
export const inventedAdmin: AdminRules = {
  sizes: {
    tables: { sql: "SIZES OF TABLES", missing: "" },
    indexes: { sql: "SIZES OF INDEXES", missing: "" },
    databases: { sql: "SIZES OF DATABASES", missing: "" },
  },
  roles: { sql: null, missing: "InventedDB has no roles." },
  grants: { sql: null, missing: "InventedDB has no grants." },
  sessions: null,
  withoutSessions: "InventedDB has no sessions.",
}
