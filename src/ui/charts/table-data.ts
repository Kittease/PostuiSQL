// What a table block shows: the first rows of a result, as text ready to be drawn.
import { truncate } from "tui"
import type { ChartSpec, Field, Row, Value } from "../../core/index.ts"
import { boolOid, isNumber } from "../../io/types.ts"
import { onOneLine } from "./labels.ts"
import { decimalsOf, formatDigits, isNumeric } from "./numbers.ts"

/** A column of a table block. */
export interface TableColumn {
  readonly name: string
  /** Numbers are aligned on the right. */
  readonly numeric: boolean
  /** One for each of the first rows, on one line. Null for NULL. */
  readonly texts: readonly (string | null)[]
}

/** The first rows of a result, and how many it has. */
export interface TableData {
  readonly columns: readonly TableColumn[]
  readonly rowCount: number
}

/** More rows than a screen shows. The others are only counted. */
const preparedRows = 300
/** More columns than a cell is ever given, so that a long value costs as much as a short one. */
const longestText = 200

/** `smallint`, `integer` and `bigint`. */
const wholeNumbers = new Set([20, 21, 23])

/** The columns that the mapping names, `x` first, or all of them when it names none. */
function columnsOf(fields: readonly Field[], { x, y, series }: ChartSpec): number[] {
  const names = [...(x === null ? [] : [x]), ...(series === null ? [] : [series]), ...y]
  if (names.length === 0) {
    return fields.map((_, index) => index)
  }
  return [...new Set(names)].map((name) => fields.findIndex((field) => field.name === name))
}

function textOf(value: Value, typeOid: number): string | null {
  if (value === null) {
    return null
  }
  if (typeOid === boolOid) {
    return value === "t" ? "true" : "false"
  }
  return truncate(onOneLine(value.slice(0, 2 * longestText)), longestText)
}

/**
 * Prepares a table. Numbers are recognised by the type of their column: digits kept as text, such
 * as a postal code, stay as they are. A `y` column that only holds numbers counts too, whatever
 * its type. Decimals are not added to columns of whole numbers.
 */
export function tableData(
  fields: readonly Field[],
  rows: readonly Row[],
  spec: ChartSpec,
): TableData {
  const first = rows.slice(0, preparedRows)
  const columns = columnsOf(fields, spec).map((index): TableColumn => {
    const name = fields[index]?.name ?? ""
    const typeOid = fields[index]?.typeOid ?? 0
    const values = first.map((row): Value => row[index] ?? null)
    const filled = values.flatMap((value) => (value === null ? [] : [value]))
    const measured = spec.y.includes(name) && filled.length > 0 && filled.every(isNumeric)
    if (!isNumber(typeOid) && !measured) {
      const texts = values.map((value) => textOf(value, typeOid))
      return { name: onOneLine(name), numeric: false, texts }
    }
    const decimals = wholeNumbers.has(typeOid) ? 0 : (spec.decimals ?? decimalsOf(filled))
    const texts = values.map((value) => (value === null ? null : formatDigits(value, decimals)))
    return { name: onOneLine(name), numeric: true, texts }
  })
  return { columns, rowCount: rows.length }
}
