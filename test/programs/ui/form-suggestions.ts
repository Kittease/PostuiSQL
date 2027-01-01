// A form whose fields suggest values: listed, chosen, closed, and another text typed in their place.
import { form } from "../../../src/ui/components/dialog.ts"
import type { FieldSuggestion } from "../../../src/ui/components/form-suggestions.ts"
import { openUiTest } from "../../helpers/ui.ts"

const types: readonly FieldSuggestion[] = [
  { value: "date", detail: "" },
  { value: "text", detail: "any length" },
  { value: "timestamp", detail: "" },
  { value: "timestamptz", detail: "with a time zone" },
]

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "│ timestamptz  with a time zone │",
  "│ date.1 │",
  "timestamptz(3) | date.2 | numeric(10,2)",
  "cancelled",
]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  const ask = () =>
    form(ui.app, {
      title: "Add a column",
      fields: [
        { name: "type", label: "Type", suggest: () => types },
        {
          name: "column",
          label: "Column",
          suggest: (values) => {
            const start = (values.type ?? "").startsWith("time") ? "date" : "none"
            return [1, 2, 3].map((index) => ({ value: `${start}.${index}`, detail: "" }))
          },
        },
        { name: "other", label: "Other", suggest: () => types },
      ],
    })
  ui.app.run(async () => {
    const values = await ask()
    console.log([values?.type, values?.column, values?.other].join(" | "))
    console.log((await ask()) === null ? "cancelled" : "accepted")
  })
  for (const keys of [
    "t i",
    "ctrl+p",
    "tab",
    "shift+tab ( 3 )",
    "tab ctrl+n",
    "escape",
    "ctrl+n ctrl+n",
    "tab",
    "n u m e r i c ( 1 0 , 2 )",
    "enter",
    "ctrl+n",
    "escape",
    "escape",
  ]) {
    await ui.settle()
    console.log(keys, ui.screen(), JSON.stringify(ui.terminal.frame.cursor))
    ui.press(...keys.split(" "))
  }
  await ui.settle()
  console.log(ui.screen())
}
