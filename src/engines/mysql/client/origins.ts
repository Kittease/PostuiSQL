// The numbers of the tables and of their columns. PostgreSQL gives its own; these servers only tell
// names, so each name gets a number the first time it is seen. It keeps it as long as the program
// runs, so that a result and the catalog agree, before and after a reconnection.
import type { Field } from "../../../core/index.ts"
import type { ColumnPacket } from "./packets.ts"
import { typeNumber } from "./values.ts"

const tables = new Map<string, number>()
const columns = new Map<string, number>()

/** The number of a name, from 1: 0 means that a column comes from no table. */
function numberIn(numbers: Map<string, number>, name: string): number {
  const known = numbers.get(name)
  if (known !== undefined) {
    return known
  }
  const number = numbers.size + 1
  numbers.set(name, number)
  return number
}

/** The number of a table or a view, for `Relation.oid` and `Field.tableOid`. */
export function tableNumber(schema: string, table: string): number {
  return numberIn(tables, `${schema}\0${table}`)
}

/**
 * The number of a column, for `Column.number` and `Field.columnNumber`. It tells nothing of its place
 * in the table.
 */
export function columnNumber(schema: string, table: string, column: string): number {
  return numberIn(columns, `${schema}\0${table}\0${column}`)
}

/** Describes a column of a result as every engine does. */
export function toField(column: ColumnPacket): Field {
  const { schema, originalTable, originalName } = column
  // An expression has no name of its own, and what SHOW gives has no schema.
  const isComputed = schema === "" || originalTable === "" || originalName === ""
  return {
    name: column.name,
    typeOid: typeNumber(column),
    typeModifier: -1,
    tableOid: isComputed ? 0 : tableNumber(schema, originalTable),
    columnNumber: isComputed ? 0 : columnNumber(schema, originalTable, originalName),
  }
}
