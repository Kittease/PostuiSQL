// What a new row still needs before the server can take it.
import type { InsertChange, Relation } from "../../core/index.ts"

/**
 * The columns of a new row that have no value, no default, and cannot be NULL, in the order of the
 * table. Only a trigger could still fill them.
 */
export function missingColumns(
  { relation, values }: InsertChange,
  relations: readonly Relation[],
): string[] {
  const { schema, name } = relation
  const table = relations.find((one) => one.schema === schema && one.name === name)
  const missing: string[] = []
  for (const column of table?.columns ?? []) {
    const { nullable, defaultValue, identity, generated } = column
    if (nullable || generated) {
      continue
    }
    const to = values.find((one) => one.column === column.name)?.to ?? { kind: "default" }
    if (to.kind === "value" ? to.value === null : defaultValue === null && identity === null) {
      missing.push(column.name)
    }
  }
  return missing
}
