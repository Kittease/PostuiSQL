// Creating a profile from a pasted URL, testing it, then editing, duplicating and deleting it.
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "Filled from the URL.",
  "The connection works: PostgreSQL",
  "Save the password?",
  "Two profiles with the same name",
  "The system keychain still has the password of sales.",
  "repo/shop-local repo/shop-staging user/shop-prod repo/sales-copy repo/shop",
]

export async function run(): Promise<void> {
  const ui = openUiTest()
  const { profiles } = ui.services.config
  const show = async (...keys: string[]) => {
    ui.press(...keys)
    for (let turn = 0; turn < 3; turn++) {
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    await ui.settle()
    console.log(keys.join(" "), ui.screen())
  }
  const paste = (text: string) => ui.terminal.input(`\x1b[200~${text}\x1b[201~`)
  await ui.settle()
  await show("n")
  paste("postgres://ada:p%40ss@db/shop?sslrootcert=system&connect_timeout=5")
  console.log(ui.screen())
  await show("ctrl+t")
  paste("postgres://ada:p%40ss@db:5433/shop?connect_timeout=5")
  console.log(ui.screen())
  await show("enter")
  await show("enter")
  // The name of a user profile, declined, then a free one: the password follows.
  await show("e")
  await show("end", "ctrl+u", ..."shop-prod", "enter")
  await show("escape")
  await show("end", "ctrl+u", ..."sales", "tab", "end", "1", "enter")
  await show("y")
  await show("enter")
  await show("n")
  await show("a", "/", "b", "enter")
  await show("escape")
  await show("k", "d", "d")
  await show("y")
  await show("y")
  await show("n")
  // A terminal that does not mark a paste types it.
  await show(..."postgres://ada@db/shop", "tab")
  await show("enter")
  console.log(JSON.stringify(profiles.items))
  console.log(profiles.items.map(({ scope, name }) => `${scope}/${name}`).join(" "))
  console.log(await ui.services.secrets.get({ scope: "repo", name: "sales" }))
}
