import type { Statement } from "../../sql/statements.ts"

/** Statements whose parameters were asked for. */
export interface AskedStatements {
  /** The text of the SQL panel then. */
  readonly text: string
  readonly statements: readonly Statement[]
  /** Where the text they were split from starts in the SQL panel. */
  readonly from: number
}

/** The values given to the `:name` parameters. They are never written to the disk. */
export interface ParametersState {
  /** The last value of each parameter, by `keyOf` in `parameters.ts`. */
  readonly values: Map<string, string>
  /** What `:params` asks about again, or null before any form was open. */
  asked: AskedStatements | null
}

/** Before any value is given. */
export function createParametersState(): ParametersState {
  return { values: new Map<string, string>(), asked: null }
}
