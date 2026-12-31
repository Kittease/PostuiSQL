// What `npm run bench` measures inside the interface: it runs on the real services, with a keyboard
// and a screen in memory in place of those of the terminal. Everything else is what users get, down
// to the bytes of each frame. The first argument is the scenario. It prints one JSON line.
//
// scroll <url>   holds Ctrl+d on `audit.events`
// help <url>     opens the help over these rows, scrolls it and closes it
// typing <url>   writes in the middle of 2,000 lines of SQL, with the suggestions of the database
// insert <url>   the same in a single statement of 2,000 lines
// chart <url>    shows blocks of a report alone, each with 10,000 rows of `audit.events`
// scan <url>     reads `audit.events` to its end, then waits until its input closes
import { performance } from "node:perf_hooks"
import type { TerminalInput, TerminalOutput } from "tui"
import type { Report, ReportBlock } from "../../src/core/index.ts"
import { serverOf } from "../../src/launch.ts"
import { createServices } from "../../src/services.ts"
import { focusPanel, openObject } from "../../src/ui/actions.ts"
import { type AppShell, createApp } from "../../src/ui/app.ts"
import { openTable } from "../../src/ui/open-table.ts"
import { OpenedReport } from "../../src/ui/report/report.state.ts"
import { refreshReport } from "../../src/ui/report/report.ts"
import { openStart } from "../../src/ui/start.ts"
import { openTerminal, type TerminalSession } from "../../src/ui/terminal.ts"

/** The lines of SQL that are open while something is typed. */
const editorLines = 2000

/** The rows of `audit.events` in the seed. */
const tableRows = 1_000_000

class Keyboard implements TerminalInput {
  readonly isTTY = false
  private listener: (chunk: Uint8Array) => void = () => {}

  on(_event: "data", listener: (chunk: Uint8Array) => void): void {
    this.listener = listener
  }

  off(): void {
    this.listener = () => {}
  }

  resume(): void {}

  pause(): void {}

  /** Gives the app what a terminal sends for a key. */
  send(text: string): void {
    this.listener(new TextEncoder().encode(text))
  }
}

class Screen implements TerminalOutput {
  readonly isTTY = true
  readonly columns = 160
  readonly rows = 50
  /** When the last bytes were written. */
  writtenAt = 0
  /** How many times something was written. */
  writes = 0

  write(): void {
    this.writes++
    this.writtenAt = performance.now()
  }

  on(): void {}

  off(): void {}
}

const turn = () => new Promise<void>((resolve) => setImmediate(resolve))
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** The interface, connected to a server. */
class Session {
  readonly app: AppShell
  readonly keyboard = new Keyboard()
  readonly screen = new Screen()
  private readonly terminal: TerminalSession

  constructor(app: AppShell) {
    this.app = app
    const { view, keys } = app
    const { keyboard: input, screen: output } = this
    this.terminal = openTerminal({ view, keys, input, output, mouse: false, colors: "truecolor" })
    app.start(this.terminal)
  }

  /** Presses a key, and returns the milliseconds until its frame was written. */
  async press(text: string): Promise<number> {
    const { keyboard, screen } = this
    const before = screen.writes
    const start = performance.now()
    // The key is handled and the frame drawn here, then its bytes are written in the next turn.
    keyboard.send(text)
    await turn()
    if (screen.writes === before) {
      throw new Error(`The key ${JSON.stringify(text)} drew nothing.`)
    }
    return screen.writtenAt - start
  }

  /** Waits until `ready` is true. */
  async until(what: string, ready: () => boolean): Promise<void> {
    const end = performance.now() + 120_000
    while (!ready()) {
      if (performance.now() > end) {
        const said = this.app.state.notifications.map(({ message }) => message).join(" ")
        throw new Error(`Waited two minutes for ${what}. ${said}`)
      }
      await pause(1)
    }
  }

  async close(): Promise<void> {
    this.terminal.stop()
    this.app.detach()
    await this.app.idle()
  }
}

async function open(url: string): Promise<Session> {
  const services = createServices({
    projectDir: undefined,
    warn: (message) => {
      throw new Error(message)
    },
  })
  const session = new Session(createApp(services, "dark", await services.config.settings()))
  const { app } = session
  app.run(() => openStart(app, { kind: "server", server: serverOf(url) }))
  await session.until("the connection", () => app.state.profile !== null)
  await app.idle()
  return session
}

/** Opens `audit.events` and waits for its first rows. */
async function openEvents(session: Session): Promise<void> {
  const { app } = session
  app.run(async () => openTable(app, { schema: "audit", name: "events" }))
  await session.until("the rows", () => app.state.grid?.rowAt(0) !== undefined)
}

async function scroll(session: Session): Promise<number[]> {
  await openEvents(session)
  const times: number[] = []
  while (times.length < 1000) {
    times.push(await session.press("\u0004"))
    // A keyboard repeats a key about 30 times a second: the rows arrive between two of them.
    await pause(5)
  }
  return times
}

/** With every action and every command, as for a user. */
async function help(session: Session): Promise<number[]> {
  await openEvents(session)
  const times: number[] = []
  for (let round = 0; round < 50; round++) {
    for (const key of ["?", "j", "j", "\u0004", "k", "q"]) {
      times.push(await session.press(key))
      await pause(1)
    }
  }
  return times
}

/** Many statements, as in a file of queries. */
function statements(lines: number): string {
  const statement = [
    "SELECT o.id, o.status, sum(i.quantity * i.unit_price) AS total -- what was ordered",
    "FROM public.orders o JOIN public.order_items i ON i.order_id = o.id",
    "WHERE o.status IN ('paid', 'shipped') AND o.created_at >= '2026-01-01'",
    "GROUP BY o.id, o.status;",
  ]
  return Array.from({ length: lines }, (_, line) => statement[line % 4] ?? "").join("\n")
}

/** One statement, as in a file of data. */
function insert(lines: number): string {
  const rows = Array.from(
    { length: lines - 1 },
    (_, row) => `  (${row}, 'ada-${row}@example.com', 'Ada', now(), NULL)`,
  )
  return ["INSERT INTO public.customers VALUES", rows.join(",\n")].join("\n")
}

async function typing(session: Session, sql: string): Promise<number[]> {
  const { app } = session
  openObject(app.state, { kind: "query", title: "bench" }, sql)
  focusPanel(app.state, "sql")
  app.redraw()
  await turn()
  await session.press(`${editorLines / 2}G`)
  await session.press("o")
  const text = "SELECT c.id, c.email FROM public.customers c WHERE c.country = 'FR' "
  // Twice before it counts: the first letters also read the names of the database.
  const times: number[] = []
  for (let round = 0; round < 7; round++) {
    for (const letter of text) {
      const time = await session.press(letter)
      if (round >= 2) {
        times.push(time)
      }
      await pause(1)
    }
    await app.idle()
  }
  return times
}

/** A report whose blocks draw as many rows as a report reads, each in its own way. */
async function chart(session: Session): Promise<number[]> {
  const { app } = session
  const types = ["line", "area", "bar", "table"] as const
  const blocks = types.map((type, index): ReportBlock => {
    const sql =
      "SELECT 'e' || id / 5 AS at, id * 7919 % 1000 AS n, 'k' || id % 5 AS kind FROM audit.events ORDER BY id LIMIT 10000"
    return {
      title: type,
      source: { kind: "sql", sql },
      chart: { type, x: "at", y: ["n"], series: type === "table" ? null : "kind", decimals: null },
      row: index + 1,
      width: 1,
    }
  })
  const report: Report = {
    scope: "user",
    name: "bench",
    title: "Bench",
    refreshSeconds: null,
    params: [],
    blocks,
  }
  const opened = new OpenedReport(report, new Map())
  opened.setBlocks(
    blocks.map((block) =>
      opened.newBlock(block, block.source.kind === "sql" ? block.source.sql : null),
    ),
  )
  app.state.report.opened = opened
  focusPanel(app.state, "results")
  refreshReport(app, opened)
  await session.until("the charts", () => opened.refreshedAt !== null)
  await app.idle()
  const failed = opened.blocks.find(({ error }) => error !== null)
  if (failed !== undefined) {
    throw new Error(failed.error ?? "")
  }
  await session.press("+")
  await session.press("z")
  const times: number[] = []
  for (let round = 0; round < 50; round++) {
    // The slowest charts are drawn as often as the others.
    for (const key of ["n", "p"]) {
      times.push(await session.press(key))
      await pause(1)
    }
  }
  await session.press("3n")
  for (let round = 0; round < 50; round++) {
    times.push(await session.press("j"))
    await pause(1)
  }
  return times
}

/** Reads one window in `step`, down to the last row. */
async function scan(session: Session, step: number): Promise<number[]> {
  const { app } = session
  await openEvents(session)
  const { grid } = app.state
  if (grid === null) {
    throw new Error("The table has no rows.")
  }
  const times: number[] = []
  const jump = app.state.settings.grid.windowSize * step
  for (let row = jump; row < tableRows; row += jump) {
    times.push(await session.press(`${jump}j`))
    await session.until(`row ${row}`, () => grid.rowAt(grid.row) !== undefined)
  }
  await session.press("G")
  await session.until("the last row", () => grid.rowAt(tableRows - 1) !== undefined)
  await app.idle()
  return times
}

const [scenario = "", url = "", step = "1"] = process.argv.slice(2)
const session = await open(url)
const times =
  scenario === "scroll"
    ? await scroll(session)
    : scenario === "help"
      ? await help(session)
      : scenario === "typing"
        ? await typing(session, statements(editorLines))
        : scenario === "insert"
          ? await typing(session, insert(editorLines))
          : scenario === "chart"
            ? await chart(session)
            : await scan(session, Number(step))
console.log(JSON.stringify({ times }))
if (scenario === "scan") {
  // Its memory is measured from outside.
  await new Promise<void>((resolve) => {
    process.stdin.on("end", resolve)
    process.stdin.resume()
  })
}
await session.close()
