// What a value tile shows: one number, and how far it is from another one.
import type { ChartSpec, Row } from "../../core/index.ts"
import { decimalsOf, formatDigits, formatNumber, parseNumber } from "./numbers.ts"

/** Where a number went since the one it is compared with. */
export type Direction = "up" | "down" | "same"

/** The number of a tile beside another one. */
export interface Comparison {
  /** The column of the other number. */
  readonly name: string
  /** The difference with its sign, such as `-1,204.50`, or null when there is no other number. */
  readonly delta: string | null
  /** The same as a share of the other number, or null when that one is zero or missing. */
  readonly percent: string | null
  readonly direction: Direction
}

/** A number ready to be drawn. */
export interface TileData {
  /** The column of the number. */
  readonly label: string
  readonly text: string
  /** Null when the mapping has a single `y` column. */
  readonly comparison: Comparison | null
}

/** Adds up what a column holds. The text is only there for a single number: it keeps every digit. */
interface Total {
  readonly value: number | null
  readonly text: string | null
}

function totalOf(rows: readonly Row[], column: number): Total {
  let count = 0
  let sum = 0
  let text = ""
  for (const row of rows) {
    const written = row[column] ?? null
    const value = parseNumber(written)
    if (value !== null) {
      count++
      sum += value
      text = written ?? ""
    }
  }
  return { value: count === 0 ? null : sum, text: count === 1 ? text : null }
}

function isShownAsZero(text: string): boolean {
  return !/[1-9]/.test(text)
}

/** Writes a change with its sign, unless it is written as zero. */
function withSign(change: number, decimals: number): string {
  const text = formatNumber(change, decimals)
  return change > 0 && !isShownAsZero(text) ? `+${text}` : text
}

function compare(name: string, value: number, other: number | null, decimals: number): Comparison {
  if (other === null) {
    return { name, delta: null, percent: null, direction: "same" }
  }
  const change = value - other
  const delta = withSign(change, decimals)
  // The direction says what is written: a change too small to be seen is none.
  const direction = isShownAsZero(delta) ? "same" : change < 0 ? "down" : "up"
  const percent = other === 0 ? null : `${withSign((change / Math.abs(other)) * 100, 1)}%`
  return { name, delta, percent, direction }
}

/**
 * Reads the number of a tile: the total of the first `y` column. A second one is what it is
 * compared with. Returns a sentence for the user when there is no number to show.
 */
export function tileData(
  rows: readonly Row[],
  y: readonly number[],
  spec: ChartSpec,
): TileData | string {
  if (y.length > 2) {
    return "A value tile takes one y column, or two to compare them. Remove the others."
  }
  const [label = "", compared] = spec.y
  const total = totalOf(rows, y[0] ?? 0)
  if (total.value === null) {
    return `The column ${label} has no number, so there is nothing to draw.`
  }
  const written = rows.flatMap((row) => y.map((column) => row[column] ?? ""))
  const decimals = spec.decimals ?? decimalsOf(written)
  const text =
    total.text === null ? formatNumber(total.value, decimals) : formatDigits(total.text, decimals)
  const comparison =
    compared === undefined
      ? null
      : compare(compared, total.value, totalOf(rows, y[1] ?? 0).value, decimals)
  return { label, text, comparison }
}
