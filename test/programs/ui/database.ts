// Going to another database: with the list, by name, to one that does not exist, then back.
import { createFakeServices } from "../../../src/core/fakes/index.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "shop (current)",
  "shop-local/postgres",
  "Could not connect to nope",
  "on shop, closed: true,true,false",
]

export async function run(): Promise<void> {
  const services = createFakeServices()
  services.connections.password = "s3cret"
  services.secrets.fallback = { password: "s3cret", source: "pgpass" }
  const ui = openUiTest({ services })
  const command = async (line: string) => {
    ui.press(":")
    ui.terminal.type(line)
    ui.press("enter")
    await ui.settle()
    console.log(ui.screen())
  }
  await ui.settle()
  ui.press("enter")
  await ui.settle()
  // From here on, only the password kept with the connection can open another one.
  services.secrets.fallback = null
  await command("db")
  ui.press("k", "enter")
  await ui.settle()
  console.log(ui.screen())
  await command("db nope")
  ui.press("escape")
  await ui.settle()
  await command("db shop")
  const { connection } = ui.app.state.session
  const closed = services.connections.opened.map((opened) => opened.closed).join()
  console.log(`on ${connection?.target.database}, closed: ${closed}`)
}
