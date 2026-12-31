// PostgreSQL, as the interface and the CLI know it. It opens no connection.
import type { Engine } from "../../core/index.ts"
import { createTypeRegistry } from "./types.ts"

/** The engine of every target that names none. */
export const postgresqlEngine: Engine = {
  id: "postgresql",
  name: "PostgreSQL",
  capabilities: { schemas: true, databases: true, readOnly: true, explain: "measure" },
  types: (definitions) => createTypeRegistry(definitions),
  describeServer: ({ version }) => `PostgreSQL ${version}`,
}
