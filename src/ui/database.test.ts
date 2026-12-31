import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../test/helpers/ui.ts"
import {
  computedField,
  createFakeServices,
  type FakeServices,
  fakeColumn,
  fakeTable,
} from "../core/fakes/index.ts"
import { ConnectionError, PgError } from "../core/index.ts"
import { Secret } from "../pg/secret.ts"
import { openObject } from "./actions.ts"
import { openSample } from "./demo.ts"
import { shownPopup } from "./editor/completion.ts"
import { countDelayMs } from "./grid/rows.ts"
import { lastSessionPath } from "./last-session.ts"
import { openTable } from "./open-table.ts"
import { connectToServer } from "./session.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/database.test.ts
const asText = { serializers: [(value: string) => value] }

const secret = "s3cr3t-pw"

const hints = (ui: UiTest) => ui.terminal.screen().at(-1)?.trim() ?? ""
const status = (ui: UiTest) => ui.terminal.screen().at(-2)?.trim() ?? ""
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
/** The screen as one line, without the borders, to find a sentence that was wrapped. */
const prose = (ui: UiTest) => ui.screen().replace(/[│╭╮╰╯─▀▄█\s]+/g, " ")
const databaseOf = (ui: UiTest) => ui.app.state.session.connection?.target.database
const denied = () =>
  new PgError({
    severity: "FATAL",
    code: "42501",
    message: 'permission denied for database "postgres"',
  })

/** Presses keys, then waits for what they started. */
async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await ui.settle()
}

/** Types a command, and runs it. */
function send(ui: UiTest, line: string): void {
  ui.press(":")
  ui.terminal.type(line)
  ui.press("enter")
}

/** Types a command, runs it and waits for what it started. */
async function run(ui: UiTest, line: string): Promise<void> {
  send(ui, line)
  await ui.settle()
}

/** Lets what a fake holds back reach it. */
async function reach(ui: UiTest): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
  ui.terminal.settle()
}

/** Opens the app connected to the profile `shop-local`, on its database `shop`. */
async function openConnected(
  options: { columns?: number; rows?: number; services?: FakeServices } = {},
): Promise<UiTest> {
  const ui = openUiTest(options)
  await ui.settle()
  await press(ui, "enter")
  return ui
}

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`:db lists the databases and goes to the one picked, at ${columns}x${rows}`, async (t) => {
    const ui = await openConnected({ columns, rows })
    const [first] = ui.services.connections.opened
    await run(ui, "db")
    t.assert.snapshot(ui.screen(), asText)
    assert.match(prose(ui), /postgres › shop \(current\)/)
    await press(ui, "k", "enter")
    assert.equal(databaseOf(ui), "postgres")
    assert.equal(first?.closed, true)
    assert.equal(ui.services.connections.opened.length, 2)
    assert.match(status(ui), /^NORMAL {2}shop-local\/postgres /)
    assert.deepEqual(messages(ui), ["Now on the database postgres."])
    await press(ui, "escape")
    ui.app.state.notifications = []
    ui.app.redraw()
    ui.terminal.settle()
    assert.match(status(ui), /postgres@localhost:5432\/postgres/)
  })
}

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`the Schema panel shows the tables of the new database, at ${columns}x${rows}`, async () => {
    const services = createFakeServices()
    const columnsOfTable = [fakeColumn("id", "bigint")]
    const table = fakeTable({ oid: 1, name: "backups", columns: columnsOfTable, rows: [] })
    services.connections.databases.find(({ name }) => name === "postgres")?.tables.push(table)
    const ui = await openConnected({ columns, rows, services })
    // It is only expanded with the focus when the screen is short.
    await press(ui, "g", "2")
    assert.match(ui.screen(), /t customers/)
    assert.doesNotMatch(ui.screen(), /backups/)

    services.connections.failNext(denied())
    await run(ui, "db postgres")
    await press(ui, "escape")
    assert.match(ui.screen(), /t customers/)

    await run(ui, "db postgres")
    assert.match(ui.screen(), /t backups/)
    assert.doesNotMatch(ui.screen(), /t customers/)

    await run(ui, "db shop")
    assert.match(ui.screen(), /t customers/)
    assert.doesNotMatch(ui.screen(), /backups/)
  })
}

describe(":db", () => {
  test("starts on the current database, and Escape changes nothing", async () => {
    const ui = await openConnected()
    await run(ui, "db")
    await press(ui, "enter")
    assert.deepEqual(messages(ui), ["Already on the database shop."])
    await run(ui, "db")
    await press(ui, "escape")
    assert.equal(ui.services.connections.opened.length, 1)
    assert.equal(databaseOf(ui), "shop")
  })

  test("says what it does, and Ctrl+c stops waiting for the list", async () => {
    const ui = await openConnected()
    ui.services.catalog.pause()
    send(ui, "db")
    await reach(ui)
    assert.match(hints(ui), /Listing the databases · Ctrl\+c cancel$/)
    await press(ui, "ctrl+c")
    ui.services.catalog.resume()
    await reach(ui)
    assert.deepEqual(ui.app.state.dialogs, [])
    assert.deepEqual(messages(ui), [])
  })

  test("reports that the databases could not be listed", async () => {
    const ui = await openConnected()
    ui.services.catalog.failNext(new Error("The list could not be read."))
    await run(ui, "db")
    assert.deepEqual(messages(ui), ["The list could not be read."])
  })

  test("does not go anywhere when the connection was replaced while it asked", async () => {
    const ui = await openConnected()
    ui.services.connections.pause()
    ui.press("j", "enter")
    await reach(ui)
    send(ui, "db")
    await reach(ui)
    assert.equal(ui.app.state.dialogs.length, 1)
    ui.services.connections.resume()
    await reach(ui)
    assert.equal(ui.app.state.profile?.name, "shop-staging")
    await press(ui, "k", "enter")
    assert.deepEqual(messages(ui), ["The connection changed meanwhile. Type :db again."])
    assert.equal(ui.services.connections.opened.length, 2)
  })

  for (const line of ["db", "db postgres"]) {
    test(`:${line} needs a connection`, async () => {
      const ui = openUiTest()
      await ui.settle()
      await run(ui, line)
      assert.deepEqual(messages(ui), ["Not connected. Connect to a profile first."])
    })
  }
})

describe(":db <name>", () => {
  test("goes there directly, and what is read is then the catalog of that database", async () => {
    const ui = await openConnected()
    const catalogNow = async () => {
      const { connection } = ui.app.state.session
      assert.ok(connection)
      return ui.services.catalog.snapshot(connection)
    }
    assert.equal((await catalogNow()).relations.length > 0, true)
    await run(ui, "db postgres")
    assert.deepEqual(ui.app.state.dialogs, [])
    const { database, relations } = await catalogNow()
    assert.equal(database, "postgres")
    assert.deepEqual(relations, [])
  })

  test("closes the rows and the table of the previous database, not the SQL text", async () => {
    const ui = openUiTest()
    await ui.settle()
    ui.app.run(() => openSample(ui.app))
    await ui.settle()
    await run(ui, "db postgres")
    assert.equal(ui.app.state.grid, null)
    assert.equal(ui.app.state.open, null)
    assert.match(ui.screen(), /FROM public\.orders;/)
  })

  test("keeps the server, the user, the encryption and the read-only mode", async () => {
    const ui = openUiTest()
    await ui.settle()
    await press(ui, "G", "enter")
    const [before] = ui.services.connections.opened
    await run(ui, "db postgres")
    const { target } = ui.services.connections.current ?? {}
    assert.deepEqual(target, { ...before?.target, database: "postgres" })
    assert.equal(target?.readOnly, true)
    assert.match(status(ui), /^NORMAL {2}shop-prod\/postgres {3}READ-ONLY/)
  })

  test("Enter on the profile goes back to its own database", async () => {
    const ui = await openConnected()
    await run(ui, "db postgres")
    assert.match(ui.screen(), /● shop-local/)
    await press(ui, "enter")
    assert.equal(databaseOf(ui), "shop")
    assert.match(status(ui), /^NORMAL {2}shop-local /)
    await press(ui, "enter")
    assert.equal(ui.services.connections.opened.length, 3)
  })

  test("the profile cannot be edited meanwhile", async () => {
    const ui = await openConnected()
    ui.services.connections.pause()
    send(ui, "db postgres")
    await reach(ui)
    ui.press("e")
    await reach(ui)
    assert.deepEqual(ui.app.state.dialogs, [])
    assert.match(messages(ui).join(), /connecting to shop-local\. Wait for it to end/)
    ui.services.connections.resume()
    await ui.settle()
    assert.equal(databaseOf(ui), "postgres")
  })

  test("a profile whose database was edited is used as it was until it connects again", async () => {
    const ui = await openConnected()
    const { profiles } = ui.app.state
    profiles.items = profiles.items.map((item) =>
      item.name === "shop-local" ? { ...item, database: "postgres" } : item,
    )
    await press(ui, "enter")
    assert.deepEqual(messages(ui), ["Already connected to shop-local."])
    await run(ui, "db postgres")
    await press(ui, "enter")
    assert.equal(databaseOf(ui), "shop")
    await press(ui, "x")
    await press(ui, "enter")
    assert.equal(databaseOf(ui), "postgres")
    assert.match(status(ui), /^NORMAL {2}shop-local /)
  })

  test("is refused while a connection opens", async () => {
    const ui = await openConnected()
    ui.services.connections.pause()
    send(ui, "db postgres")
    await reach(ui)
    assert.match(hints(ui), /Connecting to postgres · Ctrl\+c cancel$/)
    send(ui, "db shop")
    await reach(ui)
    assert.match(messages(ui).join(), /still connecting to shop-local\. Cancel it first/)
    ui.services.connections.resume()
    await ui.settle()
    assert.equal(databaseOf(ui), "postgres")
    assert.equal(ui.services.connections.opened.length, 2)
  })

  test("disconnecting while it connects leaves nothing open", async () => {
    const ui = await openConnected()
    ui.services.connections.pause()
    send(ui, "db postgres")
    await reach(ui)
    ui.press("x")
    await reach(ui)
    ui.services.connections.resume()
    await ui.settle()
    assert.equal(ui.app.state.profile, null)
    assert.equal(ui.app.state.session.connection, null)
    assert.ok(ui.services.connections.opened.every(({ closed }) => closed))
  })
})

describe("a database that cannot be opened", () => {
  test("shows the error of the server and keeps the connection", async () => {
    const ui = await openConnected()
    const { current } = ui.services.connections
    for (const [line, message] of [
      ["db postgres", /refused the connection: permission denied for database "postgres"\./],
      ["db nope", /refused the connection: database "nope" does not exist\./],
    ] as const) {
      if (line === "db postgres") {
        ui.services.connections.failNext(denied())
      }
      await run(ui, line)
      assert.match(prose(ui), message)
      await press(ui, "escape")
      assert.equal(ui.app.state.session.connection, current)
      assert.equal(current?.closed, false)
      assert.equal(ui.app.state.profile?.name, "shop-local")
      assert.match(status(ui), /^NORMAL {2}shop-local /)
    }
  })

  test("cancelled with Ctrl+c, keeps the connection", async () => {
    const ui = await openConnected()
    const { current } = ui.services.connections
    ui.services.connections.pause()
    send(ui, "db postgres")
    await reach(ui)
    await press(ui, "ctrl+c")
    assert.equal(ui.app.state.session.connection, current)
    assert.equal(current?.closed, false)
    assert.equal(ui.app.state.session.connecting, null)
  })
})

describe("the password", () => {
  /** Connects with a password that was typed and not saved. */
  async function openTyped(): Promise<UiTest> {
    const services = createFakeServices()
    services.connections.password = secret
    const ui = await openConnected({ services })
    ui.terminal.type(secret)
    await press(ui, "enter")
    await press(ui, "n")
    assert.equal(databaseOf(ui), "shop")
    return ui
  }

  test("typed for the profile is used again, without a question", async () => {
    const ui = await openTyped()
    for (const database of ["postgres", "shop"]) {
      await run(ui, `db ${database}`)
      assert.deepEqual(ui.app.state.dialogs, [])
      assert.equal(databaseOf(ui), database)
      assert.doesNotMatch(JSON.stringify(ui.app.state), /s3cr/)
    }
  })

  test("is forgotten with the connection", async () => {
    const ui = await openTyped()
    assert.notEqual(ui.app.state.session.password, null)
    await press(ui, "x")
    assert.equal(ui.app.state.session.password, null)
  })

  test("refused for the other database is asked again, and says which one it was", async () => {
    const ui = await openTyped()
    ui.services.connections.password = "changed"
    await run(ui, "db postgres")
    assert.match(prose(ui), /Password for shop-local/)
    assert.match(prose(ui), /refused the password of the current connection: password auth/)
    ui.terminal.type("changed")
    await press(ui, "enter")
    assert.equal(databaseOf(ui), "postgres")
    // The new one is kept for the next switch.
    await run(ui, "db shop")
    assert.equal(databaseOf(ui), "shop")
  })

  test("is looked for when the first database needed none", async () => {
    const ui = await openConnected()
    ui.services.connections.password = secret
    ui.services.secrets.fallback = { password: secret, source: "pgpass" }
    await run(ui, "db postgres")
    assert.deepEqual(ui.app.state.dialogs, [])
    assert.equal(databaseOf(ui), "postgres")
  })
})

test("from a URL, keeps its password and options, and is named after the new database", async () => {
  const services = createFakeServices()
  services.connections.password = secret
  const connect = services.connections.connect.bind(services.connections)
  const received: unknown[] = []
  services.connections.connect = (target, password, options) => {
    received.push([target.database, options?.applicationName, options?.serverOptions])
    return connect(target, password, options)
  }
  const ui = openUiTest({ services })
  await ui.settle()
  ui.app.run(() =>
    connectToServer(ui.app, {
      target: {
        host: "db.internal",
        port: 5433,
        database: "shop",
        user: "ada",
        sslMode: "prefer",
        sslRootCert: null,
        readOnly: true,
      },
      password: new Secret(secret),
      options: { applicationName: "job", serverOptions: "-c geqo=off" },
      warnings: [],
    }),
  )
  await ui.settle()
  for (const database of ["postgres", "shop"]) {
    await run(ui, `db ${database}`)
    assert.deepEqual(ui.app.state.dialogs, [])
    const { target } = ui.services.connections.current ?? {}
    assert.deepEqual([target?.host, target?.port, target?.user], ["db.internal", 5433, "ada"])
    assert.equal(target?.readOnly, true)
    assert.ok(status(ui).startsWith(`NORMAL  db.internal/${database}   READ-ONLY`), status(ui))
    assert.doesNotMatch(JSON.stringify(ui.app.state), /s3cr/)
  }
  assert.deepEqual(received, [
    ["shop", "job", "-c geqo=off"],
    ["postgres", "job", "-c geqo=off"],
    ["shop", "job", "-c geqo=off"],
  ])
  assert.equal(services.files.contents.get(lastSessionPath(services)), undefined)
})

test("the last session keeps the table of the database of the profile", async () => {
  const ui = await openConnected()
  const open = (name: string) =>
    ui.update((state) => openObject(state, { kind: "table", relation: { schema: "public", name } }))
  const { files } = ui.services
  const table = () => JSON.parse(files.contents.get(lastSessionPath(ui.services)) ?? "{}").table
  open("orders")
  await run(ui, "db postgres")
  assert.deepEqual(table(), { schema: "public", name: "orders" })
  assert.equal(ui.app.state.open, null)
  open("backups")
  await run(ui, "db shop")
  assert.deepEqual(table(), { schema: "public", name: "orders" })
  await run(ui, "db postgres")
  open("backups")
  const before = table()
  ui.app.detach()
  await ui.app.idle()
  assert.deepEqual(table(), before)
})

/** Puts a statement in the SQL panel, and runs it. */
async function runSql(ui: UiTest, sql: string): Promise<void> {
  ui.update((state) => openObject(state, { kind: "query", title: "scratch" }, sql))
  await press(ui, "g", "5", "enter")
}

describe("an open transaction", () => {
  test("is asked about before the switch, and Enter stays", async () => {
    const ui = await openConnected()
    await runSql(ui, "begin;")
    await run(ui, "db postgres")
    assert.match(
      prose(ui),
      /Leave shop .*A transaction is open\. Closing the connection to shop rolls/,
    )
    await press(ui, "enter")
    assert.equal(databaseOf(ui), "shop")
    assert.equal(ui.app.state.session.connection?.transactionState, "in-transaction")
    assert.equal(ui.services.connections.opened.filter(({ closed }) => !closed).length, 1)
    await run(ui, "db postgres")
    await press(ui, "y")
    assert.equal(databaseOf(ui), "postgres")
    assert.equal(ui.services.connections.opened[0]?.closed, true)
  })
})

test("a statement that is running keeps the database, and is said at once", async () => {
  for (const line of ["db", "db postgres"]) {
    const ui = await openConnected()
    const { current } = ui.services.connections
    ui.update((state) => openObject(state, { kind: "query", title: "scratch" }, "select 1"))
    current?.pause()
    ui.press("g", "5", "enter")
    await reach(ui)
    send(ui, line)
    await reach(ui)
    assert.deepEqual(messages(ui), [
      "A statement is running on shop-local. Cancel it first, or wait for it to end.",
    ])
    current?.resume()
    await ui.settle()
    assert.deepEqual(ui.app.state.dialogs, [])
    assert.equal(databaseOf(ui), "shop")
    assert.equal(ui.services.connections.opened.length, 1)
  }
})

test("a statement that can lose data is asked about with the name of the database", async () => {
  const ui = await openConnected()
  await run(ui, "db postgres")
  await runSql(ui, "drop table backups;")
  assert.match(prose(ui), /Run on shop-local\/postgres\?/)
})

test("the SQL panel suggests the tables of the new database, not those of the old one", async () => {
  const services = createFakeServices()
  const table = fakeTable({
    oid: 1,
    name: "backups",
    columns: [fakeColumn("id", "bigint")],
    rows: [],
  })
  services.connections.databases.find(({ name }) => name === "postgres")?.tables.push(table)
  const ui = await openConnected({ services })
  const suggested = async () => {
    ui.update((state) => openObject(state, { kind: "query", title: "scratch" }, ""))
    ui.press("g", "5", "i")
    ui.terminal.type("select * from ")
    const labels = () => shownPopup(ui.app.state)?.suggestions.map(({ label }) => label) ?? []
    // Before the catalog is read again, when only what was read earlier can be there.
    const first = labels()
    await ui.settle()
    const loaded = labels()
    await press(ui, "escape", "escape")
    return {
      first: first.filter((label) => label === "customers" || label === "backups"),
      loaded: loaded.filter((label) => label === "customers" || label === "backups"),
    }
  }
  assert.deepEqual((await suggested()).loaded, ["customers"])
  await run(ui, "db postgres")
  assert.deepEqual(await suggested(), { first: [], loaded: ["backups"] })
  await run(ui, "db shop")
  assert.deepEqual(await suggested(), { first: [], loaded: ["customers"] })
})

test("a report that is open runs again on the new database", async () => {
  const services = createFakeServices()
  const chart = { type: "value", x: null, y: ["n"], series: null, decimals: null } as const
  const source = { kind: "sql", sql: "select n" } as const
  const blocks = [{ title: "Total", source, chart, row: 1, width: 1 }]
  services.config.reports.items = [
    { scope: "repo", name: "numbers", title: "Numbers", refreshSeconds: null, params: [], blocks },
  ]
  for (const database of services.connections.databases) {
    const n = database.name === "shop" ? "1234" : "5678"
    database.respond("select n", { fields: [computedField("n", 23)], rows: [[n]] })
  }
  const ui = await openConnected({ services })
  await run(ui, "report numbers")
  // Drawn in large digits, so not to be found in the text of the screen.
  const shown = () => JSON.stringify(ui.app.state.report.opened?.blocks.map(({ chart }) => chart))
  assert.match(shown(), /1,234/)
  await run(ui, "db postgres")
  assert.match(shown(), /5,678/)
  assert.doesNotMatch(shown(), /1,234/)
  assert.match(status(ui), /shop-local\/postgres › Numbers/)
})

test("the count of the rows that nobody asked for makes way for the list", async () => {
  const ui = await openConnected({ columns: 160, rows: 50 })
  ui.update(() => openTable(ui.app, { schema: "audit", name: "events" }))
  await ui.settle()
  assert.match(ui.screen(), /row 1 of ~48000000/)
  const { current } = ui.services.connections
  current?.pause()
  ui.advance(countDelayMs)
  await reach(ui)
  send(ui, "db")
  await reach(ui)
  current?.resume()
  await ui.settle()
  assert.match(prose(ui), /Go to a database/)
  // Waits for all that runs, unlike with a dialog: the count would have replaced the estimate.
  await press(ui, "escape")
  assert.match(ui.screen(), /row 1 of ~48000000/)
  await run(ui, "db postgres")
  assert.equal(databaseOf(ui), "postgres")
  assert.equal(ui.app.state.grid === null, true)
  assert.equal(ui.app.state.run.results.length, 0)
})

describe("queued changes", () => {
  async function openWithChanges(): Promise<UiTest> {
    const ui = await openConnected()
    ui.update(({ queue }) => queue.insert({ schema: "public", name: "customers" }))
    return ui
  }

  for (const key of ["enter", "escape"]) {
    test(`${key} keeps them and the database`, async () => {
      const ui = await openWithChanges()
      const { current } = ui.services.connections
      await run(ui, "db postgres")
      assert.match(prose(ui), /Leave shop /)
      assert.match(prose(ui), /1 change not written .* Closing the connection to shop drops/)
      await press(ui, key)
      assert.equal(ui.app.state.session.connection, current)
      assert.equal(ui.app.state.queue.changes.length, 1)
      assert.equal(ui.services.connections.opened.filter(({ closed }) => !closed).length, 1)
    })
  }

  test("are dropped once agreed", async () => {
    const ui = await openWithChanges()
    await run(ui, "db postgres")
    await press(ui, "y")
    assert.equal(databaseOf(ui), "postgres")
    assert.deepEqual(ui.app.state.queue.changes, [])
  })

  test("are kept without a question when the switch fails", async () => {
    const ui = await openWithChanges()
    ui.services.connections.failNext(new ConnectionError("unreachable", "The server is gone."))
    await run(ui, "db postgres")
    assert.match(prose(ui), /Could not connect to postgres/)
    await press(ui, "escape")
    assert.equal(ui.app.state.queue.changes.length, 1)
  })
})
