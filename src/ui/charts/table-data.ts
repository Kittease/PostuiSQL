// What a table block shows: the rows of a result. The first ones are text ready to be drawn.
import { truncate } from "tui"
import type { ChartSpec, Field, Row, TypeRegistry, Value, ValueOutput } from "../../core/index.ts"
import { onOneLine } from "./labels.ts"
import { decimalsOf, formatDigits, isNumeric } from "./numbers.ts"

/** A column of a table block. */
export interface TableColumn {
  readonly name: string
  /** Numbers are aligned on the right. */
  readonly numeric: boolean
  /** One for each of the first rows, on one line. Null for NULL. */
  readonly texts: readonly (string | null)[]
  /** The values of the column in all the rows, for `tableText`. */
  readonly source: ColumnSource
}

/** Where the values of a column come from, and how they are written. */
interface ColumnSource {
  readonly rows: readonly Row[]
  readonly index: number
  readonly output: ValueOutput
  /** The decimals of its numbers. */
  readonly decimals: number
}

/** The rows of a result, and how many it has. */
export interface TableData {
  readonly columns: readonly TableColumn[]
  readonly rowCount: number
}

/** More rows than a screen shows. The others are written when they are scrolled to. */
const preparedRows = 300
/** More columns than a cell is ever given, so that a long value costs as much as a short one. */
const longestText = 200

/** The columns that the mapping names, `x` first, or all of them when it names none. */
function columnsOf(fields: readonly Field[], { x, y, series }: ChartSpec): number[] {
  const names = [...(x === null ? [] : [x]), ...(series === null ? [] : [series]), ...y]
  if (names.length === 0) {
    return fields.map((_, index) => index)
  }
  return [...new Set(names)].map((name) => fields.findIndex((field) => field.name === name))
}

function textOf(value: Value, output: ValueOutput): string | null {
  if (value === null) {
    return null
  }
  if (output === "boolean") {
    return value === "t" ? "true" : value === "f" ? "false" : value
  }
  return truncate(onOneLine(value.slice(0, 2 * longestText)), longestText)
}

/** A value of a column as it is drawn, on one line, or null for NULL. */
export function tableText({ numeric, texts, source }: TableColumn, row: number): string | null {
  if (row < texts.length) {
    return texts[row] ?? null
  }
  const { rows, index, output, decimals } = source
  const value: Value = rows[row]?.[index] ?? null
  return value !== null && numeric ? formatDigits(value, decimals) : textOf(value, output)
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
  types: TypeRegistry,
): TableData {
  const columns = columnsOf(fields, spec).map((index): TableColumn => {
    const name = fields[index]?.name ?? ""
    const output = types.output(fields[index]?.typeOid ?? 0)
    // All of them, so that the decimals are right for the rows that are scrolled to.
    const values = rows.map((row): Value => row[index] ?? null)
    const first = values.slice(0, preparedRows)
    const filled = values.flatMap((value) => (value === null ? [] : [value]))
    const measured = spec.y.includes(name) && filled.length > 0 && filled.every(isNumeric)
    if (output !== "number" && output !== "whole-number" && !measured) {
      const texts = first.map((value) => textOf(value, output))
      const source: ColumnSource = { rows, index, output, decimals: 0 }
      return { name: onOneLine(name), numeric: false, texts, source }
    }
    const decimals = output === "whole-number" ? 0 : (spec.decimals ?? decimalsOf(filled))
    const texts = first.map((value) => (value === null ? null : formatDigits(value, decimals)))
    const source: ColumnSource = { rows, index, output, decimals }
    return { name: onOneLine(name), numeric: true, texts, source }
  })
  return { columns, rowCount: rows.length }
}
