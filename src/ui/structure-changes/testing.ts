// An engine whose tables can be changed, for the tests of what every engine shares.
import type {
  Engine,
  StructureChange,
  StructurePlan,
  StructureRules,
  TableParts,
} from "../../core/index.ts"
import { postgresqlEngine } from "../../engines/postgresql/postgresql.engine.ts"

/** What a plan can have besides its statements. */
export interface PlanExtras {
  readonly before?: readonly string[]
  readonly after?: readonly string[]
  readonly transaction?: boolean
  readonly losses?: readonly string[]
  readonly warnings?: readonly string[]
}

/** A plan that sets a limit, then changes something with each statement. */
export function samplePlan(statements: readonly string[], extras: PlanExtras = {}): StructurePlan {
  const { before = [], after = [], transaction = true, losses = [], warnings = [] } = extras
  return {
    before,
    statements: [
      { sql: "SET LOCAL lock_timeout = '5s'", changes: false },
      ...statements.map((sql) => ({ sql, changes: true })),
    ],
    check: null,
    after,
    transaction,
    unchanged: null,
    losses,
    warnings,
  }
}

/** Makes the plan of a change. */
export type PlanOf = (
  change: StructureChange,
  table: TableParts | null,
  signal: AbortSignal | undefined,
) => Promise<StructurePlan>

/** Rules that offer nothing in particular. */
export function sampleRules(planOf: PlanOf): StructureRules {
  return {
    offers: () => ({
      types: ["bigint", "text"],
      identities: [],
      computedColumns: false,
      conversions: false,
      constraints: [],
      foreignKeyActions: [],
      indexMethods: [],
      indexExpressions: false,
      indexConditions: false,
      missing: [],
    }),
    plan: (_connection, change, table, options) => planOf(change, table, options?.signal),
  }
}

/** PostgreSQL under another name, with these rules or without any. */
export function engineWith(structure: StructureRules | null): Engine {
  const { capabilities, profile, types, dialect, rowSecurity } = postgresqlEngine
  const { buildChanges, buildComparison, readPlan, admin } = postgresqlEngine
  return {
    id: structure === null ? "without-forms" : "with-forms",
    name: "OtherDB",
    capabilities,
    profile,
    types,
    dialect,
    describeServer: ({ version }) => `OtherDB ${version}`,
    rowSecurity,
    buildChanges,
    buildComparison,
    readPlan,
    admin,
    structure,
  }
}
