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
  /** The best round of each measure, by its id. */
  readonly values: Readonly<Record<string, number>>
}

/**
 * How much worse than the reference each measure may be, as a share of it.
 *
 * The same executables were measured again and again on a shared machine, with 8 to 26 programs that
 * wanted its 18 processors. Between runs, the best round of a time changed by up to a quarter, and by
 * a fifth for those of more than 20 ms. The memory changed by 6 %. The tolerances are about twice
 * that. The size has no noise, and may grow for the other engines: only its budget limits it.
 */
export const tolerances: Readonly<Record<string, number | "budget">> = {
  size: "budget",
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

/**
 * Compares a value with the reference.
 *
 * @param today what the version of reference takes on this machine at this moment, once it was
 * measured. When it takes more than when it was recorded, so may the other. For a measure that is
 * `beside`, it is the only reference.
 */
export function compare(
  { id, name, budget, beside }: { id: string; name: string; budget: Budget; beside?: true },
  value: number,
  recorded: Reference,
  today = 0,
): Comparison {
  const before = recorded.values[id]
  const tolerance = tolerances[id]
  if (before === undefined || tolerance === undefined) {
    throw new Error(`The reference has no "${id}". Record it again: npm run guard -- --record`)
  }
  const reference = beside === true && today > 0 ? today : Math.max(before, today)
  const limit = tolerance === "budget" ? budget.limit : reference * (1 + tolerance)
  return { id, name, unit: budget.unit, reference, value, limit }
}

/** Whether a value is worse than the noise explains. A value that is not a number is. */
export function isWorse({ value, limit }: Comparison): boolean {
  return !(value <= limit)
}

/** How much more than the reference is worth another look, as a share of it. */
const doubt = 0.1

/**
 * The same for the memory after 1,000,000 rows. It hardly depends on the load, so the best of five
 * scans says more than that of a time: a smaller share already means something.
 */
const memoryDoubt = 0.03

/**
 * Whether a value must be measured again, in turns with v0.1.0: it is worse, or it is within its
 * tolerance but so far from the recorded one that the machine or a change of ours can explain it.
 */
export function isDoubtful(comparison: Comparison): boolean {
  const { id, value, reference } = comparison
  const share = id === "memory" ? memoryDoubt : doubt
  return isWorse(comparison) || (tolerances[id] !== "budget" && value > reference * (1 + share))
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
