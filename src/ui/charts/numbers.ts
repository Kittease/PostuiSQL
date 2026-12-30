// How charts read and write numbers. `Intl` is avoided: the native build has no locale data beside
// it.
import type { Value } from "../../core/index.ts"

/** Beyond these, scales cannot be computed. No real measure comes close. */
const largest = 1e300
const smallest = 1e-300

/**
 * Reads a number as the server writes it. Null for what is not one, and for `NaN` and `Infinity`,
 * which have no place on an axis.
 */
export function parseNumber(value: Value): number | null {
  if (value === null || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) {
    return null
  }
  const number = Number(value)
  if (Math.abs(number) > largest) {
    return null
  }
  return Math.abs(number) < smallest ? 0 : number
}

/** Whether the server wrote a number, `NaN` and infinite values included. */
export function isNumeric(value: Value): boolean {
  return parseNumber(value) !== null || /^(?:nan|[+-]?infinity)$/i.test(value ?? "")
}

/** Puts a number together. Zero has no sign, even when it comes from a small negative number. */
function assemble(negative: boolean, whole: string, fraction: string): string {
  const grouped = whole.replace(/\B(?=(?:\d{3})+$)/g, ",")
  const sign = negative && /[1-9]/.test(whole + fraction) ? "-" : ""
  return `${sign}${grouped}${fraction === "" ? "" : `.${fraction}`}`
}

/** Writes a number with thousands separators: `1,204`, `-3.50`. */
export function formatNumber(value: number, decimals: number): string {
  const text = Math.abs(value).toFixed(decimals)
  const [whole = "", fraction = ""] = text.split(".")
  if (!/^\d+$/.test(whole)) {
    // From 1e21, `toFixed` answers with an exponent.
    return String(value)
  }
  return assemble(value < 0, whole, fraction)
}

/** Adds one to a whole number of any length: `199` gives `200`. */
function increment(digits: string): string {
  const nines = /9*$/.exec(digits)?.[0].length ?? 0
  const kept = digits.slice(0, digits.length - nines)
  const last = Number(kept.slice(-1)) + 1
  return `${kept.slice(0, -1)}${last}${"0".repeat(nines)}`
}

/**
 * Writes a number from the text of the server, as `formatNumber` does but without losing a digit
 * of a bigint or a numeric. Halves are rounded away from zero, like Postgres does. `NaN` and
 * infinite values stay as they are.
 */
export function formatDigits(text: string, decimals: number): string {
  const match = /^([+-]?)(\d+)(?:\.(\d*))?$/.exec(text)
  if (match === null) {
    // The server writes large and small floats with an exponent.
    const value = Number(text)
    return text.trim() === "" || !Number.isFinite(value) ? text : formatNumber(value, decimals)
  }
  const whole = match[2] ?? ""
  const fraction = match[3] ?? ""
  let digits = whole + fraction.slice(0, decimals).padEnd(decimals, "0")
  if (fraction.length > decimals && fraction.charAt(decimals) >= "5") {
    digits = increment(digits)
  }
  const point = digits.length - decimals
  return assemble(match[1] === "-", digits.slice(0, point), digits.slice(point))
}

/** The most decimals of numbers whose mapping does not say how many to write. */
const defaultDecimals = 2

/**
 * How many decimals to write numbers with when nothing says it: as many as the server wrote, two
 * at most. The same count goes for all of them, so that they line up.
 */
export function decimalsOf(texts: readonly string[]): number {
  let most = 0
  for (const text of texts) {
    const match = /^[+-]?\d+(?:\.(\d*))?(e)?/i.exec(text)
    const count = match === null ? 0 : match[2] === undefined ? (match[1] ?? "").length : 2
    most = Math.max(most, Math.min(count, defaultDecimals))
  }
  return most
}

/** Writes a number with the decimals it needs, two at most. */
export function formatShort(value: number): string {
  const decimals = [0, 1].find((count) => Math.abs(value - round(value, count)) < 1e-9)
  return formatNumber(value, decimals ?? 2)
}

function round(value: number, decimals: number): number {
  const scale = 10 ** decimals
  return Math.round(value * scale) / scale
}

const units: readonly { readonly size: number; readonly suffix: string }[] = [
  { size: 1e12, suffix: "T" },
  { size: 1e9, suffix: "B" },
  { size: 1e6, suffix: "M" },
  { size: 1e3, suffix: "k" },
]

/** Writes a count in five characters at most, below a thousand trillions: `8`, `12.4k`, `1.0M`. */
export function formatCompact(count: number): string {
  // From 999,500 on, thousands would be rounded to `1000k`.
  const unit = units.find(({ size }) => count >= size * 0.9995)
  if (unit === undefined) {
    return formatNumber(count, 0)
  }
  const inUnit = count / unit.size
  return `${formatNumber(inUnit, inUnit < 99.95 ? 1 : 0)}${unit.suffix}`
}

/**
 * Returns what writes the ticks of an axis that go by `step` up to `end`. They all share a unit
 * and a number of decimals: `0.5k`, `1.0k`, `1.5k`. Thousands stay whole up to 10,000.
 */
export function tickFormat(step: number, end: number): (value: number) => string {
  if (end >= 1e15 || step < 1e-6) {
    return (value) => (value === 0 ? "0" : value.toExponential(1))
  }
  const unit = end < 1e4 ? undefined : units.find(({ size }) => end >= size)
  const size = unit?.size ?? 1
  const inUnit = step / size
  let decimals = 0
  while (decimals < 9 && Math.abs(round(inUnit, decimals) - inUnit) > inUnit * 1e-6) {
    decimals++
  }
  return (value) =>
    value === 0 ? "0" : `${formatNumber(value / size, decimals)}${unit?.suffix ?? ""}`
}

/**
 * Splits `total` whole units between sizes, in proportion. The parts always add up to `total`:
 * the units lost by rounding down go to the parts that lost the most.
 */
export function apportion(sizes: readonly number[], total: number): number[] {
  const sum = sizes.reduce((all, size) => all + size, 0)
  if (sum <= 0) {
    return sizes.map(() => 0)
  }
  const exact = sizes.map((size) => (size / sum) * total)
  const parts = exact.map((part) => Math.floor(part))
  const left = total - parts.reduce((all, part) => all + part, 0)
  const order = exact
    .map((part, index) => ({ index, lost: part - Math.floor(part) }))
    .sort((a, b) => b.lost - a.lost || a.index - b.index)
  for (const { index } of order.slice(0, left)) {
    parts[index] = (parts[index] ?? 0) + 1
  }
  return parts
}
