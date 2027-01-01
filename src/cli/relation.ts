// Finds the relation that the user names on the command line.
import {
  type CatalogSnapshot,
  type Dialect,
  type Relation,
  type RelationRef,
  relationRef,
} from "../core/index.ts"
import { relationKey } from "../db/relations.ts"
import { nameKey } from "../sql/completion-scope.ts"
import { usageError } from "./errors.ts"
import { closest } from "./suggest.ts"

/** Splits `schema.table` at the dots that are not between double quotes, and removes the quotes. */
function partsOf(text: string): string[] {
  const parts: string[] = []
  let part = ""
  let quoted = false
  for (let at = 0; at < text.length; at++) {
    const char = text.charAt(at)
    if (char === '"' && quoted && text.charAt(at + 1) === '"') {
      part += char
      at++
    } else if (char === '"') {
      quoted = !quoted
    } else if (char === "." && !quoted) {
      parts.push(part)
      part = ""
    } else {
      part += char
    }
  }
  return [...parts, part]
}

/**
 * Finds `[schema.]table`. Without a schema, the search path decides, as in a query. Double quotes
 * are only needed around a name with a dot or a quote, and the case of letters is kept. It only
 * matters when the dialect says so, or to choose between names that it tells apart.
 */
export function findRelation(snapshot: CatalogSnapshot, text: string, dialect: Dialect): Relation {
  const { relations, searchPath } = snapshot
  const parts = partsOf(text)
  const name = parts[parts.length - 1] ?? ""
  const schemas = parts.length === 1 ? searchPath : [parts.slice(0, -1).join(".")]
  for (const schema of schemas) {
    const found = relations.find((each) => each.name === name && each.schema === schema)
    if (found !== undefined) {
      return found
    }
  }
  for (const schema of dialect.ignoresNameCase ? schemas : []) {
    const close = relations.filter(
      (each) =>
        nameKey(each.name, dialect) === nameKey(name, dialect) &&
        nameKey(each.schema, dialect) === nameKey(schema, dialect),
    )
    const [found] = close
    if (found !== undefined && close.length === 1) {
      return found
    }
  }
  throw usageError(
    `There is no table or view "${text}" in the database "${snapshot.database}".${hintFor(snapshot, text, name)} Run postuisql schema list <profile> to list them.`,
  )
}

/** Suggests the same name in other schemas, or else a name that is written nearly the same. */
function hintFor(snapshot: CatalogSnapshot, text: string, name: string): string {
  const refs = snapshot.relations.map(relationRef)
  const same = refs.filter((ref) => ref.name === name)
  if (same.length > 0) {
    return ` Did you mean ${same.map(relationKey).join(" or ")}?`
  }
  const system = new Set(snapshot.schemas.filter((each) => each.system).map((each) => each.name))
  const listed = refs.filter((ref) => !system.has(ref.schema))
  const names = listed.flatMap((ref: RelationRef) => [ref.name, `${ref.schema}.${ref.name}`])
  const match = closest(text, names)
  const ref = listed.find((each) => each.name === match || `${each.schema}.${each.name}` === match)
  return ref === undefined ? "" : ` Did you mean ${relationKey(ref)}?`
}
