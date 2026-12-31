import type { Field } from "../core/result.ts"
import type { TypeRegistry } from "../core/type-registry.ts"
import type { Column } from "./rows.ts"

/**
 * The columns of a result, for the writers.
 *
 * @param types those of the database that the rows come from.
 */
export function resultColumns(fields: readonly Field[], types: TypeRegistry): Column[] {
  return fields.map(({ name, typeOid }): Column => {
    const element = types.elementOid(typeOid)
    return {
      name,
      output: types.output(typeOid),
      elements: element === null ? null : types.output(element),
    }
  })
}
