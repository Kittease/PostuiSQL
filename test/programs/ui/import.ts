// A CSV file is previewed and imported, then another one is refused.
import { resolve } from "node:path"
import { openSample } from "../../../src/ui/demo.ts"
import { importCsv } from "../../../src/ui/import/import.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "a file.csv has 1 column that is not in",
  "Row 700, column name: null value",
  "899 customers added: 899 rows imported into public.customers.",
]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  const { connections, files, shop } = ui.services
  const connection = connections.current
  if (connection === null) {
    throw new Error("The sample data is not open.")
  }
  const before = shop.records("customers").length
  const start = async (name: string, lines: readonly string[]) => {
    files.contents.set(resolve(name), lines.join("\n"))
    ui.app.run(() => importCsv(ui.app, connection, { schema: "public", name: "customers" }, name))
    await ui.settle()
    console.log(ui.screen())
  }
  const press = async (key: string) => {
    ui.press(key)
    await ui.settle()
    console.log(key, ui.screen())
  }
  const header = "id,email,name,country,tags,colour"
  const rows = Array.from(
    { length: 899 },
    (_, index) => `${9001 + index},p${index}@example.com,"Zoë ""${index}""",FR,"{a,漢字}",`,
  )

  await start("wrong.csv", [header, "x,a@b.c,Ada,FRA,{,", "9001,b@b.c,Bob,FR,{},"])
  await press("y")
  await press("enter")
  await start("a file.csv", [header, ...rows.slice(0, 699), "9999,c@b.c,,FR,{},"])
  await press("y")
  await press("j")
  await press("enter")
  await press("enter")
  await start("a file.csv", [header, ...rows])
  await press("y")
  await press("enter")
  const [message] = ui.app.state.notifications
  console.log(`${shop.records("customers").length - before} customers added: ${message?.message}`)
}
