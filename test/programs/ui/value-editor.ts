// The editing of values over the panels: JSON with a mistake, then right, an array, and commands.
import { openSample } from "../../../src/ui/demo.ts"
import { jsonProblem, prettyJson } from "../../../src/ui/value-editor/json.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "items · jsonb",
  "Line 2, column 10: A value is needed here.",
  '{\\"qty\\":12,\\"sku\\":\\"DK-15\\",\\"漢\\":[1.50,{}]}',
  ":run does not work here. Type :w or :q.",
  "status · order_status",
  '"x" is not a valid order_status.',
  "1 queued",
]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  const steps: readonly (readonly [text: string, keys: string])[] = [
    ["", "l l l l l E"],
    ["", "j f 4 x ctrl+s"],
    ["", "i 1 2 escape j A"],
    [', "漢": [1.50, {}]', "escape = ="],
    ["", "/"],
    ["漢", "enter"],
    ["", ":"],
    ["run", "enter"],
    ["", ":"],
    ["w", "enter"],
    ["", "enter"],
    ["", "ctrl+c h h h E V c"],
    ["x", "ctrl+s"],
    ["", "ctrl+c ctrl+c"],
  ]
  for (const [text, keys] of steps) {
    ui.terminal.type(text)
    ui.press(...keys.split(" "))
    await ui.settle()
    const { cursor } = ui.terminal.frame
    console.log(keys, ui.screen(), cursor?.x ?? -1, cursor?.y ?? -1)
    for (const change of ui.app.state.queue.changes) {
      console.log(JSON.stringify(change))
    }
  }
  // Deep and long values, which must not run out of stack.
  for (const text of ["[".repeat(5000) + "]".repeat(5000), `["${"é".repeat(200_000)}", 1,]`]) {
    const problem = jsonProblem(text)
    console.log(problem?.offset ?? -1, problem?.message ?? "", prettyJson(text).length)
  }
}
