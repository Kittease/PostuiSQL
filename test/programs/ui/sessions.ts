// `:sessions`: the list, its details, a search, a statement with a password, reading again, and what is
// said when there is no second connection.
import { createFakeServices } from "../../../src/core/fakes/index.ts"
import { PgError } from "../../../src/core/index.ts"
import {
  answerSessions,
  type FakeSession,
  sampleSessions,
} from "../../../src/ui/sessions/testing.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "Sessions of shop-local",
  "› 8165   app_rw   shop       checkout-api      waits for 8151    12 s  UPDATE orders SET",
  "transaction open for 12 s · waits for a lock that 8151 holds",
  "PostuiSQL (you)",
  "checkpointer",
  "› 9001",
  "(hidden: it seems to hold a password)",
  "No second connection: sorry, too many clients already.",
  "The server did not answer in 10 s.",
  "opened 3, closed 2, clipboard SELECT * FROM audit.events ORDER BY happened_at",
]

const withPassword: FakeSession = {
  id: 9001,
  state: "idle",
  sql: "ALTER ROLE ada PASSWORD 's3cret'",
}

/** What the screen has, without the time in the border, which depends on the zone of the machine. */
function print(step: string, screen: string): void {
  console.log(step, screen.replace(/\d\d:\d\d:\d\d/g, "hh:mm:ss"))
}

async function show(columns: number, rows: number): Promise<void> {
  const services = createFakeServices()
  const { shop, connections, clipboard, clock } = services
  await answerSessions(shop, sampleSessions)
  const ui = openUiTest({ columns, rows, services })
  const press = async (...keys: string[]) => {
    ui.press(...keys)
    await ui.settle()
  }
  const open = async () => {
    ui.press(":")
    ui.terminal.type("sessions")
    await press("enter")
  }
  await ui.settle()
  await press("g", "g", "enter")
  await open()
  print("list", ui.screen())
  await press("j", "j", "y")
  await press(".")
  print("server", ui.screen())
  await answerSessions(shop, [withPassword, ...sampleSessions])
  clock.advance(2000)
  await ui.settle()
  ui.press("/")
  ui.terminal.type("9001")
  await press("enter", "enter", "y")
  print("password", ui.screen())
  await press("escape")
  const full = "sorry, too many clients already"
  connections.failNext(new PgError({ severity: "FATAL", code: "53300", message: full }))
  await open()
  print("borrowed", ui.screen())
  await press("R")
  connections.opened
    .at(-1)
    ?.failNext(new PgError({ severity: "ERROR", code: "57014", message: "canceling" }))
  clock.advance(2000)
  await ui.settle()
  print("late", ui.screen())
  await press("enter")
  print("used", ui.screen())
  const closed = connections.opened.filter((connection) => connection.closed).length
  console.log(`opened ${connections.opened.length}, closed ${closed}, clipboard ${clipboard.text}`)
}

export async function run(): Promise<void> {
  await show(160, 50)
  await show(80, 24)
}
