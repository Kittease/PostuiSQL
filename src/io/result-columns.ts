import type { Field } from "../core/result.ts"
import type { TypeDefinition } from "../core/type-definition.ts"
import type { Column } from "./rows.ts"

/**
 * The columns of a result, for the writers.
 *
 * @param types those of the database (`Connection.types`), to recognise the arrays of its own types.
 */
export function resultColumns(
  fields: readonly Field[],
  types: readonly TypeDefinition[],
): Column[] {
  return fields.map(({ name, typeOid }): Column => {
    const elementOid = elementOf(typeOid, types)
    return elementOid === undefined ? { name, typeOid } : { name, typeOid, elementOid }
  })
}

/** The type of the elements, for an array of a type of the database. */
function elementOf(typeOid: number, types: readonly TypeDefinition[]): number | undefined {
  const type = types.find((candidate) => candidate.arrayOid === typeOid)
  if (type === undefined || typeOid === 0) {
    return undefined
  }
  if (type.kind === "other") {
    // The writers only read arrays separated by commas.
    return (type.delimiter ?? ",") === "," ? type.oid : undefined
  }
  return type.kind === "domain" ? baseOf(type.baseOid, types) : type.oid
}

/** The type under a domain, which can be based on another domain. */
function baseOf(oid: number, types: readonly TypeDefinition[]): number {
  const type = types.find((candidate) => candidate.oid === oid)
  return type?.kind === "domain" ? baseOf(type.baseOid, types) : oid
}
