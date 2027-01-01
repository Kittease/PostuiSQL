// Values that cannot be written back as they were read. What they come from is for the engine to say.
import { type Field, type Row, type TypeRegistry, visible } from "../../core/index.ts"
import type { SourceColumn } from "./projection.ts"

/**
 * Says why some values of a row cannot be written or looked for, with the column of the first one,
 * or gives null. A reason has no final period, as those of `analyzeEditability`.
 */
export function lockOfValues(
  types: TypeRegistry,
  fields: readonly Field[],
  columns: readonly SourceColumn[],
  row: Row,
): string | null {
  for (const { column, index } of columns) {
    const value = row[index] ?? null
    const reason = value === null ? null : types.lockOf(fields[index]?.typeOid ?? 0, value)
    if (reason !== null) {
      return `${visible(column)}: ${reason}`
    }
  }
  return null
}
