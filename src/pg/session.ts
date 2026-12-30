// What a session needs once the login is done: values written the way the codecs read them, and the
// types of the database.
import { PgError } from "../core/errors.ts"
import type { ResultSet, Row } from "../core/result.ts"
import type { TypeDefinition } from "../core/type-definition.ts"
import { createTypeRegistry } from "./types/index.ts"

/** The types of the database, and what the user should know about them. */
export interface SessionSetup {
  readonly types: readonly TypeDefinition[]
  readonly warnings: readonly string[]
}

const nameArrayOid = 1003

/**
 * The formats are set here and not at start-up for two reasons. Poolers such as PgBouncer refuse
 * a connection that starts with a parameter they do not know. And `DateStyle` at start-up would
 * lose the order of day and month chosen for a role or a database: `SET` with only `ISO` keeps it.
 *
 * With `synchronize_seqscans`, reading a large table starts where the last reader stopped. Windows
 * of rows, each read by its own statement, would then repeat some rows and miss others.
 *
 * The types without an array type are the arrays themselves, and those of the relations are left
 * out because there can be many of them. Both stay text.
 */
const setupSql = `
SET DateStyle TO ISO;
SET IntervalStyle TO postgres;
SET bytea_output TO hex;
SET synchronize_seqscans TO off;
SELECT t.oid, pg_catalog.format_type(t.oid, NULL), t.typarray, t.typtype, t.typbasetype, t.typdelim,
  (SELECT pg_catalog.array_agg(e.enumlabel ORDER BY e.enumsortorder)
   FROM pg_catalog.pg_enum AS e WHERE e.enumtypid = t.oid)
FROM pg_catalog.pg_type AS t
WHERE t.typarray <> 0 AND t.typtype <> 'p' AND (t.typrelid = 0 OR EXISTS (
  SELECT FROM pg_catalog.pg_class AS c WHERE c.oid = t.typrelid AND c.relkind = 'c'))
ORDER BY t.oid`

/**
 * Prepares a session that just opened. A server that refuses to give the types only gives a
 * warning.
 *
 * @param statementTimeoutMs a whole number, or null to keep the limit of the server.
 */
export async function setUpSession(
  query: (sql: string) => Promise<readonly ResultSet[]>,
  statementTimeoutMs: number | null,
): Promise<SessionSetup> {
  const setup = await readSetup(query)
  if (statementTimeoutMs !== null) {
    // Last and on its own, so that it neither stops the reading of the types nor is undone by it.
    await query(`SET statement_timeout TO ${statementTimeoutMs}`)
  }
  return setup
}

async function readSetup(
  query: (sql: string) => Promise<readonly ResultSet[]>,
): Promise<SessionSetup> {
  try {
    const results = await query(setupSql)
    return { types: readTypes(results.at(-1)?.rows ?? []), warnings: [] }
  } catch (error) {
    if (!(error instanceof PgError)) {
      throw error
    }
    const warning = `The types of this database could not be read: ${error.message}. The values of its own types are shown as plain text, and some dates and intervals may be refused when you edit them.`
    return { types: [], warnings: [warning] }
  }
}

function readTypes(rows: readonly Row[]): TypeDefinition[] {
  const builtins = createTypeRegistry()
  const types: TypeDefinition[] = []
  for (const [oidText, name, arrayOidText, type, baseOid, delimiter, labels] of rows) {
    const oid = Number(oidText)
    const arrayOid = Number(arrayOidText)
    if (builtins.codec(oid).kind !== "unknown") {
      continue
    }
    if (type === "e") {
      types.push({ kind: "enum", oid, name: name ?? "", arrayOid, labels: readLabels(labels) })
    } else if (type === "d") {
      types.push({ kind: "domain", oid, name: name ?? "", arrayOid, baseOid: Number(baseOid) })
    } else {
      types.push({
        kind: "other",
        oid,
        name: name ?? "",
        arrayOid,
        delimiter: delimiter ?? ",",
      })
    }
  }
  return types

  /** Null for an enum without labels. */
  function readLabels(text: string | null | undefined): string[] {
    const list = builtins.codec(nameArrayOid).decode(text ?? "{}")
    const labels: string[] = []
    for (const label of list.kind === "array" ? list.elements : []) {
      if (label?.kind === "text") {
        labels.push(label.text)
      }
    }
    return labels
  }
}
