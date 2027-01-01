// `:sizes` with its chart, `:roles`, and what is said without a connection or without roles.
import { computedField, createFakeServices } from "../../../src/core/fakes/index.ts"
import type { Profile } from "../../../src/core/index.ts"
import { defaultEngine } from "../../../src/engines/index.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "Not connected. Press Enter on a profile, then type :sizes again.",
  "5 SQL · sizes",
  "■ events  100.0%  118.4",
  "hbar-stacked · 1 row",
  "reporting",
  ':sizes does not know "views".',
  "SQLite has no roles: who may read or write the file",
]

function withEngine(profile: Profile): Profile {
  const { scope, name, host, port, database, user, sslMode, sslRootCert, readOnly } = profile
  const engine = "sqlite"
  return { scope, name, host, port, database, user, sslMode, sslRootCert, readOnly, engine }
}

async function show(isFile: boolean, lines: readonly string[]): Promise<void> {
  const services = createFakeServices()
  const { profiles } = services.config
  if (isFile) {
    profiles.items = profiles.items.map(withEngine)
  }
  const { sizes, roles } = defaultEngine().admin
  services.shop.respond(sizes.tables.sql ?? "", {
    fields: [computedField("name"), computedField("total_mb", 1700)],
    rows: [["events", "118.4"]],
  })
  services.shop.respond(roles.sql ?? "", {
    fields: [computedField("name")],
    rows: [["reporting"]],
  })
  const ui = openUiTest({ columns: 120, rows: 30, services })
  await ui.settle()
  for (const line of lines) {
    if (line === "") {
      ui.press("g", "1", "g", "g", "enter")
    } else if (line === "]") {
      ui.press("]", "]")
    } else {
      ui.press(":")
      ui.terminal.type(line)
      ui.press("enter")
    }
    await ui.settle()
    console.log(line, ui.screen())
    ui.press("escape")
    ui.app.state.notifications = []
  }
}

export async function run(): Promise<void> {
  await show(false, ["sizes", "", "sizes", "]", "roles", "sizes views"])
  await show(true, ["", "roles", "grants", "help"])
}
