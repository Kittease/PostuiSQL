// What `npm run bench` and `npm run guard` measure inside the interface. The first argument is the
// scenario. It prints one JSON line.
//
// scroll <url>   holds Ctrl+d on `audit.events`
// help <url>     opens the help over these rows, scrolls it and closes it
// typing <url>   writes in the middle of many lines of SQL, with the suggestions of the database
// insert <url>   the same in a single statement of 2,000 lines
// last-row <url> opens `audit.events` and goes to its last row, several times
// filter <url>   keeps the orders of one status, then all of them again, several times
// scan <url>     reads `audit.events` to its end, then waits until its input closes
//
// After the URL, `scan` takes how many windows of rows to move by, and `typing` how many lines.
//
// The guard also compiles this file with the sources of v0.1.0: it can only use what they have. What
// was added since is measured by `bench-added.ts`.
import { performance } from "node:perf_hooks"
import { focusPanel, openObject } from "../../src/ui/actions.ts"
import { closeBuffer } from "../../src/ui/buffers/close.ts"
import { openTable } from "../../src/ui/open-table.ts"
import { awake, open, openEvents, pause, type Session, tableRows, turn } from "./bench-session.ts"

async function scroll(session: Session): Promise<number[]> {
  await openEvents(session)
  const times: number[] = []
  while (times.length < 400) {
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

async function typing(session: Session, lines: number, sql: string): Promise<number[]> {
  const { app } = session
  openObject(app.state, { kind: "query", title: "bench" }, sql)
  focusPanel(app.state, "sql")
  app.redraw()
  await turn()
  await session.press(`${Math.floor(lines / 2)}G`)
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
      await awake(1)
    }
    await app.idle()
  }
  return times
}

/** From the key that opens the table to its last row on the screen. */
async function lastRow(session: Session): Promise<number[]> {
  const { app } = session
  const times: number[] = []
  while (times.length < 10) {
    const start = performance.now()
    await openEvents(session)
    await session.press("G")
    await session.until("the last row", () => app.state.grid?.rowAt(tableRows - 1) !== undefined)
    times.push(performance.now() - start)
    await app.idle()
    // The next one opens the table again, instead of going back to its rows.
    app.run(async () => closeBuffer(app))
    await app.idle()
  }
  return times
}

/** From the key that changes the filter to the rows of the statement that it writes. */
async function filter(session: Session): Promise<number[]> {
  const { app } = session
  app.run(async () => openTable(app, { schema: "public", name: "orders" }))
  await session.until("the orders", () => app.state.grid?.rowAt(0) !== undefined)
  await app.idle()
  app.state.grid?.goToColumn(2)
  const times: number[] = []
  while (times.length < 60) {
    const before = app.state.grid
    const start = performance.now()
    await session.press(times.length % 2 === 0 ? "f" : "X")
    await session.until(
      "the filtered rows",
      () => app.state.grid !== before && app.state.grid?.rowAt(0) !== undefined,
    )
    times.push(performance.now() - start)
    await app.idle()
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

/** The scenarios that write SQL have 2,000 lines of it, unless told otherwise. */
const editorLines = 2000

function measure(session: Session, scenario: string, size: number | null): Promise<number[]> {
  switch (scenario) {
    case "scroll":
      return scroll(session)
    case "help":
      return help(session)
    case "typing": {
      const lines = size ?? editorLines
      return typing(session, lines, statements(lines))
    }
    case "insert":
      return typing(session, editorLines, insert(editorLines))
    case "last-row":
      return lastRow(session)
    case "filter":
      return filter(session)
    case "scan":
      return scan(session, size ?? 1)
    default:
      throw new Error(`There is no scenario "${scenario}".`)
  }
}

const [scenario = "", url = "", size] = process.argv.slice(2)
const session = await open(url)
const times = await measure(session, scenario, size === undefined ? null : Number(size))
console.log(JSON.stringify({ times }))
if (scenario === "scan") {
  // Its memory is measured from outside.
  await new Promise<void>((resolve) => {
    process.stdin.on("end", resolve)
    process.stdin.resume()
  })
}
await session.close()
