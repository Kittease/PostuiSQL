// The connection of a `.env` file in the Profiles panel: offered, opened, then saved as a profile.
import { createFakeServices } from "../../../src/core/fakes/index.ts"
import { serverOf } from "../../../src/launch.ts"
import { takeOffer } from "../../../src/ui/profiles/temporary.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  ".env leads to ada@db.internal:5433/sales. Open it to connect.",
  "● .env",
  "Already connected to db.internal/shop.",
  ".env is not a saved profile. Duplicate it to save it as one.",
  "repo/shop-local repo/shop-staging user/shop-prod repo/sales",
]

export async function run(): Promise<void> {
  const system = { platform: "linux", env: {}, homeDirectory: "/home/ada" } as const
  for (const database of ["sales", "shop"]) {
    const services = createFakeServices()
    services.connections.password = "s3cret"
    const ui = openUiTest({ services })
    const url = `postgres://ada:s3cret@db.internal:5433/${database}?options=-c%20geqo%3Doff`
    ui.app.run(async () =>
      takeOffer(ui.app, {
        temporary: { name: ".env", server: serverOf(url, system) },
        problem: null,
      }),
    )
    await ui.settle()
    console.log(ui.screen(), ui.app.state.notifications.at(-1)?.message)
    const keys = database === "shop" ? ["enter", "enter", "e", "x"] : ["y", "enter"]
    for (const key of keys) {
      ui.press(key)
      await ui.settle()
      console.log(key, ui.screen(), ui.app.state.notifications.at(-1)?.message)
    }
    const { items } = services.config.profiles
    console.log(items.map(({ scope, name }) => `${scope}/${name}`).join(" "))
  }
}
