// Every dialog, one after the other, as an effect asks them.
import { confirm, form, prompt, select } from "../../../src/ui/components/dialog.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "This must be a whole number.",
  "sho2 user db 0one\ntwo\n3 543 true true null",
]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  ui.app.run(async () => {
    const name = await prompt(ui.app, { title: "Name", value: "shop" })
    const scope = await select(ui.app, {
      title: "Save in",
      options: [
        { value: "repo", label: "this repository" },
        { value: "user", label: "your home folder" },
      ],
    })
    const values = await form(ui.app, {
      title: "Profile",
      message: "How to reach the server.",
      fields: [
        { name: "host", label: "Host", required: true },
        { name: "note", label: "Note", kind: "lines", value: "one\ntwo" },
        { name: "port", label: "Port", kind: "integer", value: "543x" },
        { name: "password", label: "Password", kind: "password", value: "漢字" },
        { name: "readOnly", label: "Read-only", kind: "toggle" },
      ],
    })
    const sure = await confirm(ui.app, { title: "Drop", message: "Drop it all?", danger: true })
    const cancelled = await prompt(ui.app, { title: "Never answered" })
    console.log(
      name,
      scope,
      values?.host,
      values?.note,
      values?.port,
      values?.readOnly,
      sure,
      cancelled,
    )
  })
  for (const keys of [
    "backspace 2 enter",
    "j /",
    "h o m enter enter",
    "enter",
    "d b tab enter 3 up up home 0 down down tab enter",
    "backspace tab left x tab l enter",
    "l",
    "enter",
    "escape",
  ]) {
    await ui.settle()
    console.log(keys, ui.screen(), JSON.stringify(ui.terminal.frame.cursor))
    ui.press(...keys.split(" "))
  }
  await ui.settle()
  console.log(ui.screen())
}
