// Draws the review of a change of structure in a box over the panels.
import { visible } from "../../core/index.ts"
import { engineOf } from "../../engines/index.ts"
import type { Area } from "../draw.ts"
import { drawScriptBox, type ReviewLine } from "../review/script-box.ts"
import type { StructureReview } from "./structure-review.ts"

/** What is said above the SQL: where it runs, what is lost, then what others notice. */
function linesAbove({ base, plan, failure }: StructureReview, profile: string): ReviewLine[] {
  if (failure !== null) {
    return [...failure.lines]
  }
  if (plan === null) {
    return [{ text: "The SQL is being written.", tone: "text" }]
  }
  const { rollback } = engineOf(base.connection.target).dialect.transaction
  const where = plan.transaction
    ? `This runs on ${profile}, in one transaction.`
    : `This runs on ${profile}. It is kept as soon as it has run: ${rollback} does not undo it.`
  return [
    { text: `Nothing has run yet. ${where}`, tone: "text" },
    ...plan.losses.map((one): ReviewLine => ({ text: visible(one), tone: "error" })),
    ...plan.warnings.map((one): ReviewLine => ({ text: visible(one), tone: "warning" })),
  ]
}

/** Draws the overlay. A statement that failed has a mark. */
export function drawStructureReview(area: Area, review: StructureReview, profile: string): void {
  const { failure, words, script } = review
  const { error } = area.theme
  drawScriptBox(area, {
    title: words.title,
    failed: failure !== null,
    above: linesAbove(review, profile),
    script,
    markOf: (index) => (index === failure?.place ? { sign: "!", color: error } : null),
  })
}
