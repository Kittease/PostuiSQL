// The messages queue and expire, and what is running is shown until it is cancelled.
import { cancelledError } from "../../../src/core/index.ts"
import { notify } from "../../../src/ui/actions.ts"
import { busy } from "../../../src/ui/busy.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = ["Connecting to shop 1 s", "Nothing is running"]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  ui.update((state) => {
    notify(state, "Copied.", "success")
    notify(state, "The server is slow.", "warning")
  })
  console.log(ui.screen())
  ui.advance(4000)
  console.log(ui.screen())
  ui.app.run(() =>
    busy(ui.app, { label: "Connecting to shop" }, (signal) => {
      return new Promise<void>((_, reject) => {
        signal.addEventListener("abort", () => reject(cancelledError()))
      })
    }),
  )
  ui.advance(1200)
  ui.advance(0)
  console.log(ui.screen())
  ui.press("ctrl+c")
  await ui.settle()
  console.log(ui.screen())
  ui.press("escape", "ctrl+c")
  console.log(ui.screen())
}
