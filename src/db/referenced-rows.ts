// Finds the rows a foreign key can point to, by the start of their key or a part of their name.
import type {
  CatalogSnapshot,
  Column,
  Connection,
  Dialect,
  ForeignKey,
  RelationRef,
  TypeDefinition,
} from "../core/index.ts"

/** What a column with a foreign key points to. */
export interface Reference {
  readonly relation: RelationRef
  /** The column whose value the reference holds. */
  readonly key: string
  /** The column that tells the rows apart for a reader, or null when none is text. */
  readonly label: string | null
}

/** A row that a reference can point to. */
export interface ReferencedRow {
  /** Its key, as the server writes it. */
  readonly key: string
  /** The start of its text, or null when it has none. */
  readonly label: string | null
}

/** How to look for rows. */
export interface ReferencedRowsOptions {
  /** Aborting it cancels the request. */
  readonly signal?: AbortSignal
  /** The longest the server may look for them. */
  readonly timeoutMs?: number
}

/** The most rows that are read. */
export const maxReferencedRows = 50

/** The longest label that is read, in characters. */
const longestLabel = 200

const plainText: ReadonlySet<number> = new Set([25, 1043])
const paddedText = 1042

/** Whether a type holds text that names something: `char(n)`, `citext` and domains included. */
function holdsText(typeOid: number, types: readonly TypeDefinition[]): boolean {
  let oid = typeOid
  for (;;) {
    const type = types.find((one) => one.oid === oid)
    if (type?.kind !== "domain") {
      return plainText.has(oid) || oid === paddedText || /(?:^|\.)citext$/.test(type?.name ?? "")
    }
    oid = type.baseOid
  }
}

/**
 * The first column of type `text` or `varchar`. Without one, the first that holds text in another
 * type: those are most often codes and addresses.
 */
function labelOf(
  columns: readonly Column[],
  key: string,
  types: readonly TypeDefinition[],
): string | null {
  const others = columns.filter(({ name }) => name !== key)
  const found =
    others.find(({ typeOid }) => plainText.has(typeOid)) ??
    others.find(({ typeOid, typeName }) => typeName === "citext" || holdsText(typeOid, types))
  return found?.name ?? null
}

/**
 * Finds what a column points to, or null when it is in no foreign key. A key of this column alone
 * goes before one of several columns.
 *
 * @param types those of the connection.
 */
export function referenceOf(
  { schema, name }: RelationRef,
  column: string,
  { foreignKeys, relations }: CatalogSnapshot,
  types: readonly TypeDefinition[],
): Reference | null {
  const own = foreignKeys.filter(
    ({ from, columns }) => from.schema === schema && from.name === name && columns.includes(column),
  )
  const foreignKey: ForeignKey | undefined =
    own.find(({ columns }) => columns.length === 1) ?? own.at(0)
  const key = foreignKey?.referencedColumns[foreignKey.columns.indexOf(column)]
  if (foreignKey === undefined || key === undefined) {
    return null
  }
  const { to } = foreignKey
  const target = relations.find((one) => one.schema === to.schema && one.name === to.name)
  return {
    relation: { schema: to.schema, name: to.name },
    key,
    label: target === undefined ? null : labelOf(target.columns, key, types),
  }
}

/**
 * The statement that looks for rows. Its first parameter is the pattern of the key, and the second
 * that of the label.
 */
export function referencedRowsSql({ relation, key, label }: Reference, dialect: Dialect): string {
  // With the name of the table: a bare name in ORDER BY would be that of a column of the result.
  const keyColumn = `r.${dialect.quoteIdentifier(key)}`
  const labelColumn = label === null ? null : `r.${dialect.quoteIdentifier(label)}`
  const shown = labelColumn === null ? "NULL" : dialect.asText(labelColumn, longestLabel)
  const inKey = dialect.matches(keyColumn, dialect.placeholder(1))
  const inLabel =
    labelColumn === null ? "" : ` OR ${dialect.matches(labelColumn, dialect.placeholder(2))}`
  return [
    `SELECT ${dialect.asText(keyColumn, null)}, ${shown}`,
    `FROM ${dialect.relationName(relation)} AS r`,
    `WHERE ${inKey}${inLabel}`,
    `ORDER BY ${keyColumn}`,
    `LIMIT ${maxReferencedRows}`,
  ].join("\n")
}

/** How well a row answers what was typed: the lower, the better. */
function rankOf({ key, label }: ReferencedRow, wanted: string): number {
  const name = label?.toLowerCase() ?? ""
  if (key.toLowerCase() === wanted) {
    return 0
  }
  return name.startsWith(wanted) ? 1 : name.includes(` ${wanted}`) ? 2 : 3
}

/**
 * Reads the rows whose key starts with a text, or whose label contains it, whatever the case. The
 * best ones are first, among the first rows in the order of the key. An empty text gives the first
 * rows of the table.
 *
 * The request has a read-only transaction of its own, so that cancelling it never breaks one of the
 * user. It rejects with a `RefusedError` while the user has one open.
 */
export async function findReferencedRows(
  connection: Connection,
  reference: Reference,
  text: string,
  dialect: Dialect,
  options: ReferencedRowsOptions = {},
): Promise<readonly ReferencedRow[]> {
  const { signal, timeoutMs = 0 } = options
  const escaped = text.replace(/[\\%_]/g, "\\$&")
  const patterns = reference.label === null ? [`${escaped}%`] : [`${escaped}%`, `%${escaped}%`]
  const request = signal === undefined ? { timeoutMs } : { signal, timeoutMs }
  const { rows } = await connection.transaction(
    (transaction) => transaction.execute(referencedRowsSql(reference, dialect), patterns, request),
    signal === undefined ? { readOnly: true } : { signal, readOnly: true },
  )
  const seen = new Set<string>()
  const found: ReferencedRow[] = []
  for (const row of rows) {
    const key = row[0] ?? null
    // A column of a key of several columns can hold the same value in many rows.
    if (key !== null && !seen.has(key)) {
      seen.add(key)
      found.push({ key, label: row[1] ?? null })
    }
  }
  const wanted = text.toLowerCase()
  return found.sort((a, b) => rankOf(a, wanted) - rankOf(b, wanted))
}
