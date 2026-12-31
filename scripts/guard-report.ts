// When `npm run guard` says that PostgreSQL users got something worse: the reference, how much more
// is only noise, and the table of the results.
import type { Budget } from "./bench-report.ts"

type Unit = Budget["unit"]

/** What was measured on the version of reference, on one machine. */
export interface Reference {
  readonly tag: string
  /** The machine, as `machineName` writes it. */
  readonly machine: string
  readonly date: string
  /** The time of the yardstick, in milliseconds. */
  readonly yardstick: number
  /** The best round of each measure, by its id. */
  readonly values: Readonly<Record<string, number>>
}

/**
 * How much worse than the reference each measure may be, as a share of it.
 *
 * The same executable was measured again and again on a shared machine, with 8 to 26 programs that
 * wanted its 18 processors. Between runs, the best round of a time changed by up to a quarter once
 * scaled, and by a fifth for those of more than 20 ms. The memory changed by 6 %. The tolerances are
 * about twice that. The size has no noise: its tolerance is what may be added for other engines.
 */
export const tolerances: Readonly<Record<string, number>> = {
  size: 0.2,
  start: 0.5,
  connect: 0.4,
  query: 0.4,
  "last-row": 0.4,
  filter: 0.5,
  scroll: 0.5,
  help: 0.5,
  typing: 0.5,
  insert: 0.5,
  rest: 0.15,
  memory: 0.15,
}

/** One measure, compared. */
export interface Comparison {
  readonly id: string
  readonly name: string
  readonly unit: Unit
  readonly reference: number
  readonly value: number
  /** The most that is still accepted. */
  readonly limit: number
}

/** The part of a slower yardstick that is given to the times. Never less than 1. */
export function scaleOf(yardstick: number, { yardstick: before }: Reference): number {
  return Math.max(1, yardstick / before)
}

/**
 * Compares a value with the reference. On a busy machine a time may be longer, by `scale`. The
 * memory and the size do not depend on what else runs.
 */
export function compare(
  { id, name, budget: { unit } }: { id: string; name: string; budget: Budget },
  value: number,
  reference: Reference,
  scale: number,
): Comparison {
  const before = reference.values[id]
  const tolerance = tolerances[id]
  if (before === undefined || tolerance === undefined) {
    throw new Error(`The reference has no "${id}". Record it again: npm run guard -- --record`)
  }
  const limit = before * (1 + tolerance) * (unit === "ms" ? scale : 1)
  return { id, name, unit, reference: before, value, limit }
}

/** Whether a value is worse than the noise explains. A value that is not a number is. */
export function isWorse({ value, limit }: Comparison): boolean {
  return !(value <= limit)
}

/** Writes the comparisons as a Markdown table, to paste in a ticket. */
export function comparisonTable(comparisons: readonly Comparison[], tag: string): string {
  const rows = comparisons.map((comparison) => {
    const { name, unit, reference, value, limit } = comparison
    const write = (amount: number) => `${amount.toFixed(2)} ${unit}`
    const change = (value / reference - 1) * 100
    const sign = change < 0 ? "" : "+"
    return [
      ...[name, write(reference), write(value), `${sign}${change.toFixed(0)} %`, write(limit)],
      isWorse(comparison) ? "WORSE" : "ok",
    ]
  })
  const header = ["Measure", tag, "Now", "Change", "Limit", ""]
  return [header, header.map(() => "---"), ...rows]
    .map((cells) => `| ${cells.join(" | ")} |`)
    .join("\n")
}
