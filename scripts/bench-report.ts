// What the numbers of `npm run bench` mean: the budgets, and the table that compares them. Every
// budget is also in docs/spec.md.

/** The limits of the interface as a native executable, in milliseconds or megabytes. */
export interface Budget {
  readonly limit: number
  readonly unit: "ms" | "MB"
}

/** The time from the start of the program to its first frame on the terminal. */
export const startBudget: Budget = { limit: 50, unit: "ms" }

/** The work of one frame: from a key to the bytes that show what it did. */
export const frameBudget: Budget = { limit: 8, unit: "ms" }

/** The most memory the program ever needed. */
export const memoryBudget: Budget = { limit: 150, unit: "MB" }

/** The time from the start of the program to the tables of the server on the screen. */
export const connectBudget: Budget = { limit: 100, unit: "ms" }

/** The time from the key that opens `audit.events` to its last row. */
export const lastRowBudget: Budget = { limit: 200, unit: "ms" }

/** The time from the key that changes a filter to the rows it keeps. */
export const filterBudget: Budget = { limit: 30, unit: "ms" }

/** The time a script waits for the answer of a small query, from the start of the program to its end. */
export const queryBudget: Budget = { limit: 150, unit: "ms" }

/** The memory of the program once it is connected and waits for a key. */
export const restBudget: Budget = { limit: 20, unit: "MB" }

/** The size of the executable, with room for the other engines. */
export const sizeBudget: Budget = { limit: 24, unit: "MB" }

/** One thing that was measured, as many times as there are values. */
export interface Measure {
  readonly name: string
  readonly budget: Budget
  readonly values: readonly number[]
}

/**
 * The value that a share of the others do not exceed: 0.5 is the middle one. NaN without values.
 */
export function quantile(values: readonly number[], share: number): number {
  const sorted = [...values].sort((one, other) => one - other)
  return sorted[Math.ceil(share * sorted.length) - 1] ?? sorted[0] ?? Number.NaN
}

/**
 * Whether the middle value is within the budget. The slowest ones say more about what else the
 * machine was doing: they are shown, not judged.
 */
export function isMet({ values, budget }: Measure): boolean {
  return quantile(values, 0.5) <= budget.limit
}

/** Writes the measures as a Markdown table, to paste in a ticket. */
export function reportOf(measures: readonly Measure[]): string {
  const rows = measures.map((measure) => {
    const { name, budget, values } = measure
    const write = (share: number) => `${quantile(values, share).toFixed(1)} ${budget.unit}`
    const limit = `${budget.limit} ${budget.unit}`
    const verdict = isMet(measure) ? "met" : "MISSED"
    return [name, write(0), write(0.5), write(0.95), write(1), limit, verdict]
  })
  const header = ["Measure", "Fastest", "Middle", "95 %", "Slowest", "Budget", ""]
  return [header, header.map(() => "---"), ...rows]
    .map((cells) => `| ${cells.join(" | ")} |`)
    .join("\n")
}
