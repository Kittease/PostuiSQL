// Results laid out for a person: a title, then a small table.
import type { Row } from "../io/rows.ts"
import type { CommandContext } from "./context.ts"
import { textColumns } from "./rows.ts"

/** Prints a title and a table of text. Prints nothing when there are no rows. */
export async function printSection(
  context: CommandContext,
  title: string,
  headings: readonly string[],
  content: readonly Row[],
): Promise<void> {
  if (content.length === 0) {
    return
  }
  await context.print(`\n${title}:\n`)
  const rows = context.rows(textColumns(...headings))
  for (const row of content) {
    await rows.row(row)
  }
  await rows.end()
}
