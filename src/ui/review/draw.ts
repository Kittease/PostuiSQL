// Draws the review of the queue in a box over the panels.
import { countChanges, markOf } from "../changes.ts"
import type { Area } from "../draw.ts"
import type { Review } from "./review.ts"
import { drawScriptBox, type ReviewLine } from "./script-box.ts"

/** What is said above the SQL. */
function linesAbove({ failure, warnings }: Review, profile: string): readonly ReviewLine[] {
  if (failure !== null) {
    return failure.lines
  }
  const text = `Nothing is written yet. This runs on ${profile}, in one transaction.`
  return [
    { text, tone: "text" },
    ...warnings.map((one): ReviewLine => ({ text: one, tone: "warning" })),
  ]
}

/** Draws the overlay, with the sign of what each statement does. */
export function drawReview(area: Area, review: Review, profile: string): void {
  const { theme } = area
  drawScriptBox(area, {
    title: `Review ${countChanges(review.changes.length)}`,
    failed: review.failure !== null,
    above: linesAbove(review, profile),
    script: review.shown,
    markOf: (index) => {
      const statement = review.statementAt(index)
      if (statement === null) {
        return null
      }
      return review.hasFailed(statement)
        ? { sign: "!", color: theme.error }
        : markOf(statement.kind, theme)
    },
  })
}
