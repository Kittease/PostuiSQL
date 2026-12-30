// How charts write numbers. `Intl` is avoided: the native build has no locale data beside it.

/** Writes a number with thousands separators: `1,204`, `-3.50`. */
export function formatNumber(value: number, decimals: number): string {
  const text = Math.abs(value).toFixed(decimals)
  const [whole = "", fraction] = text.split(".")
  if (!/^\d+$/.test(whole)) {
    // From 1e21, `toFixed` answers with an exponent.
    return String(value)
  }
  const grouped = whole.replace(/\B(?=(?:\d{3})+$)/g, ",")
  const sign = value < 0 && /[1-9]/.test(text) ? "-" : ""
  return `${sign}${grouped}${fraction === undefined ? "" : `.${fraction}`}`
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
