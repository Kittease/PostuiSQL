// The value axis: how much a row of the screen is worth, and which rows have a number.

/** A vertical scale around a line at zero. */
export interface Scale {
  /** The rows above the zero line. */
  readonly above: number
  /** The rows below the zero line. */
  readonly below: number
  /** What one row is worth. */
  readonly perRow: number
  /** The rows from one tick to the next. */
  readonly tickRows: number
  /** What a tick adds to the one before: `perRow` times `tickRows`. */
  readonly step: number
}

/** The numbers a scale must reach. */
export interface Extent {
  /** The largest, at least 0. */
  readonly high: number
  /** The smallest, at most 0. */
  readonly low: number
  /** Whether they are all whole, so that ticks are whole too. */
  readonly whole: boolean
}

/** The extent of some numbers, gaps left out. Zero is always part of it. */
export function extentOf(values: readonly (number | null)[]): Extent {
  let high = 0
  let low = 0
  let whole = true
  for (const value of values) {
    if (value !== null) {
      high = Math.max(high, value)
      low = Math.min(low, value)
      whole = whole && Number.isInteger(value)
    }
  }
  return { high, low, whole }
}

/** Absorbs the rounding of floats, where 0.3 / 0.1 is slightly less than 3. */
const tolerance = 1e-9

function rowsFor(size: number, perRow: number): number {
  return Math.ceil(size / perRow - tolerance)
}

/** Lists 1, 2, 2.5 and 5 times the powers of ten, from the first that is at least `from`. */
function niceSteps(from: number): number[] {
  const power = Math.floor(Math.log10(from))
  const steps: number[] = []
  for (let exponent = power; exponent <= power + 2; exponent++) {
    // A negative power of ten is not exact, but the division by a positive one is rounded well.
    const scale = 10 ** Math.abs(exponent)
    for (const mantissa of [1, 2, 2.5, 5]) {
      steps.push(exponent < 0 ? mantissa / scale : mantissa * scale)
    }
  }
  return steps.filter((step) => step >= from * (1 - tolerance))
}

/**
 * Fits numbers in some rows, the zero line not counted. Ticks are round numbers and fall exactly
 * between two rows, so a bar that reaches a tick ends where its label is. Among the scales that do
 * that, this is the one that uses the most of the height.
 *
 * Returns null when there are not enough rows: one is needed on each side of zero with values.
 */
export function fitScale(extent: Extent, rows: number): Scale | null {
  const { whole } = extent
  const low = -extent.low
  const high = extent.high === 0 && low === 0 ? 1 : extent.high
  if (rows < (high > 0 ? 1 : 0) + (low > 0 ? 1 : 0)) {
    return null
  }
  const closest = Math.max(rows < 4 ? 1 : 2, Math.ceil(rows / 8))
  // Two ticks at least, unless whole ticks cannot be that close.
  const widest = whole && Math.max(high, low) <= 2 ? rows : Math.max(closest, rows >> 1)
  let best: Scale | null = null
  for (let tickRows = closest; tickRows <= widest; tickRows++) {
    for (const step of niceSteps(((high + low) / rows) * tickRows)) {
      const perRow = step / tickRows
      const above = rowsFor(high, perRow)
      const below = rowsFor(low, perRow)
      if (above + below > rows || (whole && !Number.isInteger(step))) {
        continue
      }
      if (best === null || perRow < best.perRow * (1 - tolerance)) {
        // The rows left over go to the side that has values, above when both do.
        const spare = rows - above - below
        best = {
          above: high > 0 ? above + spare : 0,
          below: high > 0 ? below : below + spare,
          perRow,
          tickRows,
          step,
        }
      }
      break
    }
  }
  return best
}

/** A number written on the axis. */
export interface Tick {
  readonly value: number
  /** Rows from the zero line: 1 is the row above it, -1 the row below, 0 the line itself. */
  readonly row: number
}

/** The ticks of a scale, zero included, from the lowest to the highest. */
export function ticksOf(scale: Scale): Tick[] {
  const { above, below, tickRows, step } = scale
  const ticks: Tick[] = []
  for (let at = -Math.floor(below / tickRows); at * tickRows <= above; at++) {
    ticks.push({ value: at === 0 ? 0 : at * step, row: at === 0 ? 0 : at * tickRows })
  }
  return ticks
}

/** The height of a value, in eighths of a row. What is not zero is always visible. */
export function eighthsOf(value: number, perRow: number): number {
  const eighths = Math.round((Math.abs(value) / perRow) * 8)
  return value === 0 ? 0 : Math.max(1, eighths)
}
