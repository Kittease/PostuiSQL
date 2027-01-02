// Several connections with the keys: `o`, `gs`, `gS`, `:connect`, `Enter` and `x`, one that does not open,
// a profile that is renamed while it is behind, and the questions before quitting. Then the row of a
// connection from a URL, and the marks in Unicode and in ASCII.
import { createFakeServices } from "../../../src/core/fakes/index.ts"
import { serverTarget } from "../../../src/core/index.ts"
import { focusPanel, openObject } from "../../../src/ui/actions.ts"
import { goToId } from "../../../src/ui/components/list.ts"
import { openTable } from "../../../src/ui/open-table.ts"
import type { App } from "../../../src/ui/panel.ts"
import { connectToServer } from "../../../src/ui/session.ts"
import { openUiTest, type UiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "o: shop-local [shop-staging]",
  "g s: [shop-local] shop-staging",
  "g S: shop-local [shop-staging]",
  "1 g s: [shop-local] shop-staging",
  ":connect shop-prod: shop-local shop-staging [shop-prod]",
  "2  shop-staging",
  "3  shop-prod RO (on the screen)",
  "j enter: [shop-local] shop-staging shop-prod",
  "x: [shop-local] shop-staging",
  "failed: shop-local [shop-staging]",
  "cancelled: shop-local [shop-staging]",
  "renamed [shop-staging]",
  "renamed is open behind. Close it with x before you delete it.",
  "stops: 0, asked 1 time",
  "stops: 1",
  "◐ db.internal… RO temp",
  "● shop-local    ~ repo",
  "SQL · shop-local · orders",
  "db.internal/shop RO",
  "@ db.internal~ RO temp",
  "rows: 4, then 3",
]

async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  for (const key of keys) {
    ui.press(key)
    await ui.settle()
  }
}

async function command(ui: UiTest, line: string): Promise<void> {
  ui.press(":")
  ui.terminal.type(line)
  await press(ui, "enter")
}

/** The app of the connection on the screen. */
function shownApp({ app }: UiTest): App {
  const apps: App[] = []
  app.everyWorkspace((one) => {
    apps.push(one)
  })
  return apps[0] ?? app
}

const names = ({ app }: UiTest) =>
  app.state.connections.items.map(({ name, isShown }) => (isShown ? `[${name}]` : name)).join(" ")

/** Puts the cursor of Profiles on a row, then presses a key. */
async function on(ui: UiTest, row: string, key: string): Promise<void> {
  const { state } = shownApp(ui)
  focusPanel(state, "profiles")
  goToId(state.profiles.list, row)
  await press(ui, key)
}

/** A connection from a URL with a profile beside it, which has a queued change. */
async function showUrl(): Promise<void> {
  const ui = openUiTest({ colors: "none" })
  await ui.settle()
  const target = serverTarget(
    {
      host: "db.internal",
      port: 5433,
      database: "shop",
      user: "ada",
      sslMode: "prefer",
      sslRootCert: null,
      readOnly: true,
    },
    null,
    false,
    null,
    null,
  )
  ui.app.run(() => connectToServer(ui.app, { target, password: null, options: {}, warnings: [] }))
  await ui.settle()
  await on(ui, "repo/shop-local", "o")
  const beside = shownApp(ui)
  openTable(beside, { schema: "public", name: "orders" })
  await ui.settle()
  focusPanel(beside.state, "results")
  await press(ui, "d", "d")
  focusPanel(beside.state, "profiles")
  ui.app.redraw()
  ui.terminal.settle()
  console.log(ui.screen())
  await on(ui, "temporary", "enter")
  console.log(ui.screen())
  await press(ui, "g", "s")
  await command(ui, "set ui.glyphs ascii")
  console.log(ui.screen())
  const { list } = ui.app.state.profiles
  const before = list.items.length
  await on(ui, "temporary", "x")
  console.log(`rows: ${before}, then ${list.items.length}`)
  ui.app.detach()
  await ui.app.idle()
}

export async function run(): Promise<void> {
  const services = createFakeServices()
  const ui = openUiTest({ columns: 100, rows: 30, services })
  const say = (what: string) => console.log(`${what}: ${names(ui)}`)
  await ui.settle()
  await press(ui, "enter")
  await on(ui, "repo/shop-staging", "o")
  say("o")
  console.log(ui.screen())
  await press(ui, "g", "s")
  say("g s")
  console.log(ui.screen())
  await press(ui, "g", "S")
  say("g S")
  await press(ui, "1", "g", "s")
  say("1 g s")
  await command(ui, "connect shop-prod")
  say(":connect shop-prod")
  await command(ui, "connect")
  console.log(ui.screen())
  await press(ui, "g", "g", "enter")
  say("j enter")
  await on(ui, "user/shop-prod", "x")
  say("x")
  console.log(ui.screen())

  await on(ui, "repo/shop-staging", "enter")
  services.connections.failNext(new Error("The host was not found."))
  await on(ui, "user/shop-prod", "o")
  console.log(ui.screen())
  await press(ui, "escape")
  say("failed")
  services.connections.pause()
  focusPanel(shownApp(ui).state, "profiles")
  ui.press("o")
  await new Promise<void>((resolve) => setImmediate(resolve))
  ui.terminal.settle()
  await press(ui, "ctrl+c")
  services.connections.resume()
  await ui.settle()
  say("cancelled")

  await on(ui, "repo/shop-local", "e")
  ui.press("ctrl+u")
  ui.terminal.type("renamed")
  await press(ui, "enter")
  console.log(names(ui))
  await press(ui, "d", "d")
  console.log(ui.screen())
  console.log(shownApp(ui).state.notifications.at(-1)?.message)

  await press(ui, "g", "s")
  const { state } = shownApp(ui)
  openObject(state, { kind: "query", title: "scratch" }, "")
  state.editor.vim.replaceText("select 1")
  await press(ui, "g", "s", "q")
  console.log(ui.screen())
  console.log(`stops: ${ui.stops()}, asked ${shownApp(ui).state.dialogs.length} time`)
  await press(ui, "y")
  console.log(`stops: ${ui.stops()}`)
  ui.app.detach()
  await ui.app.idle()
  console.log(services.connections.opened.map(({ closed }) => closed).join())
  await showUrl()
}
