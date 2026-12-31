// The line of a layout: what is read and written back, what is left out, and the mistakes.
import {
  PanelLayoutError,
  parsePanelLayout,
  writePanelLayout,
} from "../../../src/core/panel-layout.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "1/2/3/4 | 5/6",
  "(1/2/3/4):40 | 5:30%/6",
  "-3/-2/-4 | 1:40 | 6",
  '"\\u001b" at character 3 means nothing in a layout.',
  "11 Too many parentheses are inside one another at character 11.",
]

export async function run(): Promise<void> {
  const lines = [
    "1/2/3/4|5/6",
    " ( 1/2 / 3/4 ) : 40 |\t5:30 % / 6",
    "5\u00a0|\u00a06",
    "2/-3/5 | 6",
    "6/(1/2/3/4 | 5)",
    "-1/-2/-3/-4 | -5:9/6",
    "((3 | 1):12/2):50% | 6:80",
    "-3/-2/-4 | 1:40 | 6",
    "6",
  ]
  for (const line of lines) {
    const layout = parsePanelLayout(line)
    console.log(writePanelLayout(layout), JSON.stringify(layout))
  }

  const mistakes = [
    "",
    "5 | 6/5",
    "5 | 7",
    "6/(1/2 | 5",
    "1/2) | 5",
    "5:0 | 6",
    `5:${"9".repeat(400)} | 6`,
    "5: | 6",
    "(5:30):20 | 6",
    "2 | (5 | 6):40",
    "5:40",
    "-5 | -6",
    "5 |",
    "-(1/2) | 5",
    "5 6",
    "5 | 🐘",
    "5 \u001b[31m",
    "(".repeat(100_000),
  ]
  for (const line of mistakes) {
    try {
      console.log("read", writePanelLayout(parsePanelLayout(line)))
    } catch (error) {
      console.log(
        error instanceof PanelLayoutError ? `${error.position} ${error.message}` : "other",
      )
    }
  }
}
