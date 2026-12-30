// The picture of the interface in README.md, drawn by the interface itself.
import { openSample } from "../src/ui/demo.ts"
import { openUiTest } from "../test/helpers/ui.ts"

/** The size of the picture. GitHub shows this many columns without a scroll bar. */
const size = { columns: 100, rows: 28 }

/** Draws what `postuisql --demo` shows when it opens, as text, one line per row. */
export async function drawScreenshot(): Promise<string> {
  const ui = openUiTest(size)
  await ui.settle()
  await openSample(ui.app)
  ui.app.redraw()
  await ui.settle()
  return ui
    .screen()
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
}

const start = "<!-- The picture is written by npm run docs. Do not edit it. -->\n"
const end = "\n<!-- End of the picture. -->"

/** Puts a picture in the place that a README keeps for it, and leaves the rest as it is. */
export function withScreenshot(readme: string, screenshot: string): string {
  const from = readme.indexOf(start)
  const to = readme.indexOf(end, from)
  if (from < 0 || to < 0) {
    throw new Error(
      `README.md has no place for the picture, between "${start.trim()}" and "${end.trim()}".`,
    )
  }
  return `${readme.slice(0, from + start.length)}\n\`\`\`text\n${screenshot}\n\`\`\`\n${readme.slice(to)}`
}
