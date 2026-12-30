// Connecting: a wrong password, the right one, the keychain, a failure, then a disconnection.
import { createFakeServices } from "../../../src/core/fakes/index.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "The server refused this password",
  "Save the password?",
  "Could not connect to shop-staging",
  "Disconnected from shop-local.",
]

export async function run(): Promise<void> {
  const services = createFakeServices()
  services.connections.password = "s3cret"
  const ui = openUiTest({ services })
  await ui.settle()
  ui.press("enter")
  await ui.settle()
  for (const password of ["wrong", "s3cret"]) {
    console.log(ui.screen())
    ui.terminal.type(password)
    ui.press("enter")
    await ui.settle()
  }
  console.log(ui.screen())
  ui.press("n")
  await ui.settle()
  services.connections.failNext(new Error("The host was not found."))
  ui.press("j", "enter")
  await ui.settle()
  console.log(ui.screen())
  ui.press("escape")
  await ui.settle()
  ui.press("x")
  await ui.settle()
  console.log(ui.screen(), services.connections.opened.map(({ closed }) => closed).join())
  ui.press("enter")
  ui.press("ctrl+c")
  await ui.settle()
  console.log(ui.app.state.session.connecting, ui.app.state.profile?.name)
}
