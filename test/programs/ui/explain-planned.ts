// `:explain` with an engine that measures nothing: it says why, and shows the steps only.
import { createFakeServices } from "../../../src/core/fakes/index.ts"
import type { Engine, Profile } from "../../../src/core/index.ts"
import { engines } from "../../../src/engines/index.ts"
import { postgresqlEngine } from "../../../src/engines/postgresql/postgresql.engine.ts"
import { openObject } from "../../../src/ui/actions.ts"
import { barePlan } from "../../../src/ui/explain/testing.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "No plan yet. :explain shows how the server would run the statement of the SQL panel. ",
  "OtherDB does not tell how long the steps of a statement take",
  "│ Only planned · select 1",
  "SCAN orders",
  ':explain does not know "verbose". Type :explain alone.',
]

const planning: Engine = {
  id: "other",
  name: "OtherDB",
  capabilities: {
    schemas: true,
    databases: true,
    readOnly: true,
    explain: "plan",
    enforcesSizes: true,
  },
  profile: postgresqlEngine.profile,
  types: postgresqlEngine.types,
  dialect: postgresqlEngine.dialect,
  describeServer: ({ version }) => `OtherDB ${version}`,
  rowSecurity: null,
  buildChanges: postgresqlEngine.buildChanges,
  buildComparison: postgresqlEngine.buildComparison,
  readPlan: () =>
    Promise.resolve(barePlan({ label: "QUERY PLAN", below: [{ label: "SCAN orders" }] })),
  admin: postgresqlEngine.admin,
  structure: null,
}

function withEngine(profile: Profile): Profile {
  const { scope, name, host, port, database, user, sslMode, sslRootCert, readOnly } = profile
  const engine = planning.id
  return { scope, name, host, port, database, user, sslMode, sslRootCert, readOnly, engine }
}

export async function run(): Promise<void> {
  const registry = engines as Engine[]
  registry.push(planning)
  const services = createFakeServices()
  const { profiles } = services.config
  profiles.items = profiles.items.map(withEngine)
  const ui = openUiTest({ columns: 160, rows: 30, services })
  await ui.settle()
  ui.press("g", "g", "enter")
  await ui.settle()
  ui.update((state) => {
    openObject(state, { kind: "query", title: "scratch" }, "select 1")
    state.tab = "explain"
  })
  console.log(ui.screen())
  for (const line of ["explain analyze", "explain", "explain verbose", "help"]) {
    ui.press(":")
    ui.terminal.type(line)
    console.log(ui.screen())
    ui.press("enter")
    await ui.settle()
    console.log(line, ui.screen())
    ui.advance(10_000)
  }
  registry.pop()
}
