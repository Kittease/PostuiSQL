// What `:explain analyze` can do with the engine of the connection.
import type { Engine } from "../../core/index.ts"

/** Whether the engine can measure a statement, at least one that only reads. */
export function canMeasure({ capabilities }: Engine): boolean {
  return capabilities.explain !== "plan"
}

/** Why the engine cannot measure a statement, as a sentence for the user, or null when it can. */
export function measuringProblem(engine: Engine, writes: boolean): string | null {
  const { name, capabilities } = engine
  if (!canMeasure(engine)) {
    return `${name} does not tell how long the steps of a statement take, so :explain analyze has nothing to measure. :explain shows the steps.`
  }
  return capabilities.explain === "measure-reads" && writes
    ? `${name} only measures statements that read, and this one writes. :explain plans it without running it.`
    : null
}
