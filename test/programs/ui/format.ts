// The formatter in the SQL editor: a statement, a selection, the whole text, and undo.
import { focusPanel, openObject } from "../../../src/ui/actions.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "SELECT a, 'é漢'",
  "  AND y = :b;",
  "The SQL text is already formatted.",
]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  ui.update((state) => {
    const sql = "select 1,2;\n-- note\nselect a,'é漢' from t\n where x=1 and y=:b;\n\nselect 3,4"
    openObject(state, { kind: "query", title: "scratch" }, sql)
    focusPanel(state, "sql")
  })
  for (const keys of [
    "3 j",
    "= =",
    "u",
    "V =",
    "u",
    "g g = G",
    "u",
    ": f o r m a t enter",
    ": f o r m a t enter",
  ]) {
    ui.press(...keys.split(" "))
    console.log(keys, ui.screen(), JSON.stringify(ui.terminal.frame.cursor))
  }
}
