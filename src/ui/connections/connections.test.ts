// Opening several connections, going from one to another and closing them, with the keys.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { createFakeServices, type FakeServices } from "../../core/fakes/index.ts"
import { type Profile, profileWithName, serverTarget } from "../../core/index.ts"
import { focusPanel, openObject } from "../actions.ts"
import { goToId } from "../components/list.ts"
import { lastSessionPath } from "../last-session.ts"
import type { App } from "../panel.ts"
import { takeOffer } from "../profiles/temporary.ts"
import { mostConnections } from "./open.ts"

const sizes = [
  [80, 24],
  [160, 50],
] as const

const local = "repo/shop-local"
const staging = "repo/shop-staging"
const prod = "user/shop-prod"

/** The app of the connection on the screen. */
function shownApp({ app }: UiTest): App {
  const apps: App[] = []
  app.everyWorkspace((one) => apps.push(one))
  return apps[0] ?? assert.fail("There is no workspace.")
}

/** Presses keys one by one, each once the work of the one before has ended. */
async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  for (const key of keys) {
    ui.press(key)
    await ui.settle()
  }
}

/** Presses keys that start something a fake holds back, and lets it reach the fake. */
async function start(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await new Promise<void>((resolve) => setImmediate(resolve))
  ui.terminal.settle()
}

/** Puts the cursor of Profiles on a row, with the focus. */
function goTo(ui: UiTest, row: string): void {
  const { state } = shownApp(ui)
  focusPanel(state, "profiles")
  goToId(state.profiles.list, row)
  ui.app.redraw()
  ui.terminal.settle()
}

/** Presses a key on a row of Profiles. */
async function on(ui: UiTest, row: string, key: string): Promise<void> {
  goTo(ui, row)
  await press(ui, key)
}

async function command(ui: UiTest, line: string): Promise<void> {
  ui.press(":")
  ui.terminal.type(line)
  await press(ui, "enter")
}

/** Opens the app, then each of these rows with `o`. */
async function openRows(
  rows: readonly string[],
  services = createFakeServices(),
  [columns, lines]: readonly [number, number] = [80, 24],
): Promise<UiTest> {
  const ui = openUiTest({ columns, rows: lines, services })
  await ui.settle()
  for (const row of rows) {
    await on(ui, row, "o")
  }
  return ui
}

const message = (ui: UiTest) => shownApp(ui).state.notifications.at(-1)?.message ?? ""
const names = (ui: UiTest) =>
  ui.app.state.connections.items.map(({ name, isShown }) => (isShown ? `[${name}]` : name)).join()
const closed = ({ services }: UiTest) => services.connections.opened.map((one) => one.closed)
const prose = (ui: UiTest) => ui.screen().replace(/[│╭╮╰╯─▀▄█\s]+/g, " ")

/** Types in the scratch query of the connection on the screen. */
function typeText(ui: UiTest, text: string): void {
  const { state } = shownApp(ui)
  openObject(state, { kind: "query", title: "scratch" }, "")
  state.editor.vim.replaceText(text)
  ui.app.redraw()
  ui.terminal.settle()
}

/** Counts every call to a service, and to a connection, from now on. */
function countCalls({ services }: UiTest): () => number {
  let calls = 0
  const { connections, catalog, data, config, secrets, clipboard, files } = services
  const { profiles, snippets, reports } = config
  for (const gate of [
    ...[connections, catalog, data, profiles, snippets, reports, secrets, clipboard, files],
    ...connections.opened,
  ]) {
    const pass: unknown = Reflect.get(gate, "pass")
    assert.ok(typeof pass === "function")
    Reflect.set(gate, "pass", (...given: readonly unknown[]) => {
      calls++
      return Reflect.apply(pass, gate, given)
    })
  }
  return () => calls
}

/** As many profiles as asked, named `db-1`, `db-2`... */
function manyProfiles(count: number): FakeServices {
  const services = createFakeServices()
  const first: Profile = services.config.profiles.items[0] ?? assert.fail("No profile.")
  services.config.profiles.items = Array.from({ length: count }, (_, index) =>
    profileWithName(first, `db-${index + 1}`),
  )
  return services
}

describe("o", () => {
  for (const size of sizes) {
    test(`keeps the connection there was, and gs calls no service, at ${size.join("x")}`, async () => {
      const ui = await openRows([local, staging], createFakeServices(), size)
      assert.equal(names(ui), "shop-local,[shop-staging]")
      assert.deepEqual(closed(ui), [false, false])
      assert.match(ui.terminal.screen().at(-2) ?? "", /shop-staging/)
      assert.equal(shownApp(ui).state.focus, "schema")

      const calls = countCalls(ui)
      await press(ui, "g", "s")
      assert.equal(names(ui), "[shop-local],shop-staging")
      assert.match(ui.terminal.screen().at(-2) ?? "", /shop-local/)
      await press(ui, "g", "s")
      assert.equal(names(ui), "shop-local,[shop-staging]")
      assert.equal(calls(), 0)
      // The count works: another key makes calls.
      await command(ui, "run")
      await press(ui, "g", "2", "R")
      assert.ok(calls() > 0)
    })

    test(`says so in the hints once several are open, at ${size.join("x")}`, async () => {
      const ui = await openRows([local], createFakeServices(), size)
      assert.doesNotMatch(ui.terminal.screen().at(-1) ?? "", /beside/)
      await on(ui, staging, "o")
      goTo(ui, staging)
      const expected = "Enter open · / search · x disconnect · o open beside · n new"
      assert.ok(ui.terminal.screen().at(-1)?.includes(expected), ui.terminal.screen().at(-1))
    })
  }

  test("does what Enter does without any connection, or on the one that is open", async () => {
    const ui = await openRows([local])
    assert.equal(names(ui), "[shop-local]")
    assert.equal(shownApp(ui).id, ui.app.id)
    await on(ui, local, "o")
    assert.equal(message(ui), "Already connected to shop-local.")
    assert.equal(ui.services.connections.opened.length, 1)
  })

  test("goes to a profile that is open behind, as Enter does", async () => {
    const ui = await openRows([local, staging])
    for (const key of ["o", "enter"]) {
      await on(ui, local, key)
      assert.equal(names(ui), "[shop-local],shop-staging", key)
      await on(ui, staging, key)
      assert.equal(names(ui), "shop-local,[shop-staging]", key)
    }
    assert.equal(ui.services.connections.opened.length, 2)
  })

  test("opens the same profile once, even while it connects", async () => {
    const ui = await openRows([local])
    ui.services.connections.pause()
    goTo(ui, staging)
    await start(ui, "o")
    assert.equal(names(ui), "shop-local,[shop-staging]")
    await start(ui, "g", "s")
    assert.equal(names(ui), "[shop-local],shop-staging")
    for (const key of ["o", "enter"]) {
      await start(ui, "g", "1", key)
      assert.equal(names(ui), "shop-local,[shop-staging]")
      await start(ui, "g", "s")
    }
    ui.services.connections.resume()
    await ui.settle()
    // It went on behind, and took no place on the screen when it ended.
    assert.equal(names(ui), "[shop-local],shop-staging")
    assert.deepEqual(closed(ui), [false, false])
  })

  test("opens a third one while the second connects", async () => {
    const ui = await openRows([local])
    ui.services.connections.pause()
    for (const row of [staging, prod]) {
      goTo(ui, row)
      await start(ui, "o")
    }
    ui.services.connections.resume()
    await ui.settle()
    assert.equal(names(ui), "shop-local,shop-staging,[shop-prod]")
  })

  test("waits for the first connection", async () => {
    const ui = await openRows([])
    ui.services.connections.pause()
    await start(ui, "enter")
    await start(ui, "j", "o")
    assert.match(message(ui), /^PostuiSQL is still connecting to shop-local\./)
    ui.services.connections.resume()
    await ui.settle()
    assert.equal(names(ui), "[shop-local]")
  })

  test("refuses the tenth connection", async () => {
    const count = mostConnections + 1
    const rows = Array.from({ length: count }, (_, index) => `repo/db-${index + 1}`)
    const ui = await openRows(rows.slice(0, -1), manyProfiles(count))
    assert.equal(ui.services.connections.opened.length, 9)
    await on(ui, rows.at(-1) ?? "", "o")
    assert.equal(
      message(ui),
      "9 connections are open, which is the most. Close one with x in Profiles.",
    )
    assert.equal(ui.services.connections.opened.length, 9)
    assert.equal(ui.app.state.connections.items.length, 9)
    // One that is open can still be shown, and one that closes leaves its place.
    await on(ui, "repo/db-4", "o")
    assert.match(names(ui), /\[db-4\]/)
    await press(ui, "g", "1", "x")
    await on(ui, rows.at(-1) ?? "", "o")
    assert.match(names(ui), /\[db-10\]$/)
  })

  test("opens the connection of a .env file beside a profile, once", async () => {
    const services = createFakeServices()
    const ui = openUiTest({ services })
    const server = {
      target: serverTarget(
        {
          host: "db.internal",
          port: 5433,
          database: "shop",
          user: "ada",
          sslMode: "prefer",
          sslRootCert: null,
          readOnly: false,
        },
        null,
        false,
        null,
        null,
      ),
      password: null,
      options: {},
      warnings: [],
    }
    takeOffer(ui.app, { temporary: { name: ".env", server }, problem: null })
    await ui.settle()
    for (const row of [local, "temporary"]) {
      await on(ui, row, "o")
    }
    assert.equal(names(ui), "shop-local,[db.internal/shop]")
    await on(ui, local, "enter")
    await on(ui, "temporary", "o")
    assert.equal(names(ui), "shop-local,[db.internal/shop]")
    assert.equal(services.connections.opened.length, 2)
    await on(ui, "temporary", "x")
    assert.equal(names(ui), "[shop-local]")
  })
})

describe("gs and gS", () => {
  test("go around the connections, and to a number", async () => {
    const ui = await openRows([local, staging, prod])
    for (const [keys, expected] of [
      [["g", "s"], "shop-local"],
      [["g", "S"], "shop-prod"],
      [["2", "g", "s"], "shop-staging"],
      [["g", "S"], "shop-local"],
      [["3", "g", "s"], "shop-prod"],
      [["2", "g", "S"], "shop-local"],
      [["1", "g", "s"], "shop-local"],
    ] as const) {
      await press(ui, ...keys)
      assert.equal(shownApp(ui).state.profile?.name, expected, keys.join(" "))
    }
    await press(ui, "4", "g", "s")
    assert.equal(message(ui), "There is no connection 4. Type :connect to see them.")
    assert.equal(names(ui), "[shop-local],shop-staging,shop-prod")
  })

  test("say that there is no other connection", async () => {
    for (const rows of [[], [local]]) {
      for (const keys of [
        ["g", "s"],
        ["g", "S"],
        ["2", "g", "s"],
      ]) {
        const ui = await openRows(rows)
        await press(ui, ...keys)
        assert.equal(message(ui), "No other connection is open. Open one with o in Profiles.")
      }
    }
  })

  test("work from every panel, the editor included", async () => {
    const ui = await openRows([local, staging])
    for (const panel of ["1", "2", "3", "4", "5", "6"]) {
      const before = names(ui)
      await press(ui, "g", panel, "g", "s")
      assert.notEqual(names(ui), before, panel)
    }
  })
})

describe("a connection that does not open", () => {
  /** What must be the same once the other one is gone. */
  const describeFirst = (ui: UiTest) => [ui.screen(), ui.app.state.focus, closed(ui)[0]]

  async function openFirst(): Promise<UiTest> {
    const ui = await openRows([local])
    openObject(ui.app.state, { kind: "table", relation: { schema: "public", name: "orders" } })
    goTo(ui, staging)
    return ui
  }

  test("goes away once its failure is read, and the one before is as it was", async () => {
    const ui = await openFirst()
    const before = describeFirst(ui)
    ui.services.connections.failNext(new Error("The host was not found."))
    await press(ui, "o")
    assert.match(prose(ui), /Could not connect to shop-staging/)
    assert.equal(names(ui), "shop-local,[shop-staging]")
    await press(ui, "escape")
    assert.deepEqual(describeFirst(ui), before)
    assert.equal(names(ui), "[shop-local]")
  })

  test("goes away when it is cancelled", async () => {
    const ui = await openFirst()
    const before = describeFirst(ui)
    ui.services.connections.pause()
    await start(ui, "o")
    assert.match(ui.screen(), /Connecting to shop-staging/)
    await press(ui, "ctrl+c")
    assert.deepEqual(describeFirst(ui), before)
    ui.services.connections.resume()
    await ui.settle()
    assert.deepEqual(closed(ui), [false])
  })

  test("goes away when it is closed meanwhile, and its connection is not kept", async () => {
    const ui = await openFirst()
    ui.services.connections.pause()
    await start(ui, "o")
    await start(ui, "g", "1", "x")
    assert.equal(names(ui), "[shop-local]")
    ui.services.connections.resume()
    await ui.settle()
    assert.equal(names(ui), "[shop-local]")
    assert.ok(closed(ui).slice(1).every(Boolean))
  })

  test("shows nothing when it was behind", async () => {
    const ui = await openFirst()
    ui.services.connections.pause()
    await start(ui, "o")
    await start(ui, "g", "s")
    ui.services.connections.failNext(new Error("The host was not found."))
    ui.services.connections.resume()
    await ui.settle()
    assert.equal(names(ui), "[shop-local],shop-staging")
    assert.doesNotMatch(prose(ui), /Could not connect/)
    await press(ui, "g", "s", "escape")
    assert.equal(names(ui), "[shop-local]")
  })

  test("asks before the text that was typed there is lost", async () => {
    const ui = await openFirst()
    ui.services.connections.pause()
    await start(ui, "o")
    typeText(ui, "select 1")
    await press(ui, "ctrl+c")
    assert.match(prose(ui), /Close shop-staging/)
    await press(ui, "escape")
    // It is kept, and can be reached.
    assert.equal(names(ui), "shop-local,[not connected]")
    await press(ui, "g", "s", "g", "s")
    assert.equal(shownApp(ui).state.editor.vim.buffer.text, "select 1")
    await on(ui, prod, "x")
    await press(ui, "y")
    assert.equal(names(ui), "[shop-local]")
    ui.services.connections.resume()
  })
})

describe("x", () => {
  test("closes the connection of the row, on the screen or behind", async () => {
    const ui = await openRows([local, staging, prod])
    await on(ui, local, "x")
    assert.equal(names(ui), "shop-staging,[shop-prod]")
    assert.equal(message(ui), "Disconnected from shop-local.")
    await on(ui, prod, "x")
    assert.equal(names(ui), "[shop-staging]")
    assert.equal(message(ui), "Disconnected from shop-prod.")
    assert.deepEqual(closed(ui), [true, false, true])
    // With one left, the key does what it always did, whatever the row.
    await on(ui, local, "x")
    assert.equal(names(ui), "")
    assert.deepEqual(closed(ui), [true, true, true])
    assert.match(ui.screen(), /not connected/)
  })

  test("says that a profile is not open, once several are", async () => {
    const ui = await openRows([local, staging])
    await on(ui, prod, "x")
    assert.equal(message(ui), "shop-prod is not open.")
    assert.deepEqual(closed(ui), [false, false])
  })

  test("asks over the connection that would lose something, and stays there", async () => {
    const ui = await openRows([local, staging])
    await press(ui, "g", "s")
    typeText(ui, "select 1")
    await press(ui, "g", "s")
    await on(ui, local, "x")
    assert.equal(names(ui), "[shop-local],shop-staging")
    assert.match(prose(ui), /Close shop-local What you typed in scratch is not in a file/)
    await press(ui, "escape")
    assert.deepEqual(closed(ui), [false, false])
    await on(ui, local, "x")
    await press(ui, "y")
    assert.equal(names(ui), "[shop-staging]")
    assert.deepEqual(closed(ui), [true, false])
  })

  test("asks about queued changes, and can review them", async () => {
    const ui = await openRows([local, staging])
    shownApp(ui).state.queue.insert({ schema: "public", name: "orders" })
    await on(ui, staging, "x")
    assert.match(prose(ui), /1 change not written to the database yet/)
    await press(ui, "enter")
    assert.equal(names(ui), "shop-local,[shop-staging]")
    assert.match(prose(ui), /INSERT INTO/)
    await press(ui, "escape")
    await on(ui, staging, "x")
    await press(ui, "j", "enter")
    assert.equal(names(ui), "[shop-local]")
    assert.deepEqual(closed(ui), [false, true])
  })

  test("asks before an open transaction is rolled back with its connection", async () => {
    const ui = await openRows([local, staging])
    typeText(ui, "begin")
    focusPanel(shownApp(ui).state, "sql")
    await press(ui, "enter")
    // Only the transaction is left to lose.
    shownApp(ui).state.editor.vim.replaceText("")
    await on(ui, staging, "x")
    assert.match(prose(ui), /A transaction is open\. Closing it rolls it back: run COMMIT/)
    assert.match(prose(ui), /Roll back and close/)
    await press(ui, "y")
    assert.equal(names(ui), "[shop-local]")
    assert.deepEqual(closed(ui), [false, true])
  })

  test("is refused while a statement runs", async () => {
    const ui = await openRows([local, staging])
    typeText(ui, "select 1")
    focusPanel(shownApp(ui).state, "sql")
    const connection = ui.services.connections.opened[1]
    connection?.pause()
    await start(ui, "enter")
    goTo(ui, staging)
    await start(ui, "x")
    assert.match(message(ui), /^A statement is running on shop-staging\. Cancel it first/)
    await start(ui, "g", "s")
    goTo(ui, staging)
    await start(ui, "x")
    assert.match(message(ui), /^A statement is running on shop-staging\. Go to it to cancel it/)
    connection?.resume()
    await ui.settle()
    assert.deepEqual(closed(ui), [false, false])
  })
})

describe(":connect", () => {
  test("goes to a connection, or opens the profile beside", async () => {
    const ui = await openRows([local])
    await command(ui, "connect shop-prod")
    assert.equal(names(ui), "shop-local,[shop-prod]")
    await command(ui, "connect shop-local")
    assert.equal(names(ui), "[shop-local],shop-prod")
    await command(ui, "connect shop-local")
    assert.equal(message(ui), "Already connected to shop-local.")
    await command(ui, "connect nowhere")
    assert.equal(
      shownApp(ui).state.notifications[0]?.message,
      'There is no profile "nowhere". The Profiles panel lists them.',
    )
    assert.equal(ui.services.connections.opened.length, 2)
  })

  for (const size of sizes) {
    test(`lists the connections, and goes to one, at ${size.join("x")}`, async () => {
      const ui = await openRows([local, prod], createFakeServices(), size)
      openObject(shownApp(ui).state, {
        kind: "table",
        relation: { schema: "audit", name: "events" },
      })
      await press(ui, "g", "s")
      shownApp(ui).state.queue.insert({ schema: "public", name: "orders" })
      await command(ui, "connect")
      assert.match(ui.screen(), /╭─ Go to a connection ─/)
      assert.match(ui.screen(), /1 {2}shop-local \(on the screen\) · 1 queued/)
      assert.match(ui.screen(), /2 {2}shop-prod RO · audit\.events/)
      await press(ui, "j", "enter")
      assert.equal(names(ui), "shop-local,[shop-prod]")
    })
  }

  test("says that nothing is open", async () => {
    const ui = await openRows([])
    await command(ui, "connect")
    assert.equal(message(ui), "No connection is open. Open a profile first.")
  })
})

describe("a profile that is open behind", () => {
  test("cannot be deleted", async () => {
    const ui = await openRows([local, staging])
    goTo(ui, local)
    await press(ui, "d", "d")
    assert.equal(message(ui), "shop-local is open behind. Close it with x before you delete it.")
    assert.equal(shownApp(ui).state.dialogs.length, 0)
    assert.equal(ui.services.config.profiles.items.length, 3)
    await on(ui, local, "x")
    await press(ui, "d", "d", "y")
    assert.equal(ui.services.config.profiles.items.length, 2)
  })

  test("can neither be edited nor deleted while it connects", async () => {
    const ui = await openRows([local])
    ui.services.connections.pause()
    goTo(ui, staging)
    await start(ui, "o")
    await start(ui, "g", "s")
    for (const keys of [["e"], ["d", "d"]]) {
      await start(ui, ...keys)
      assert.match(message(ui), /^PostuiSQL is connecting to shop-staging\./)
      assert.equal(shownApp(ui).state.dialogs.length, 0)
    }
    ui.services.connections.resume()
    await ui.settle()
  })

  test("keeps its connection under its new name", async () => {
    const ui = await openRows([local, staging])
    await on(ui, local, "e")
    ui.press("ctrl+u")
    ui.terminal.type("renamed")
    await press(ui, "enter")
    assert.equal(names(ui), "renamed,[shop-staging]")
    assert.match(message(ui), /^renamed is saved\. Connect again to use its new settings\./)
    await on(ui, "repo/renamed", "enter")
    assert.equal(names(ui), "[renamed],shop-staging")
    assert.deepEqual(closed(ui), [false, false])
  })
})

describe("quitting", () => {
  /** Two connections, each with a text that is in no file. */
  async function openTyped(): Promise<UiTest> {
    const ui = await openRows([local, staging])
    for (const text of ["select 2", "select 1"]) {
      typeText(ui, text)
      shownApp(ui).state.queue.insert({ schema: "public", name: "orders" })
      await press(ui, "g", "s")
    }
    return ui
  }

  test("asks in each connection, then closes them all", async () => {
    const ui = await openTyped()
    await press(ui, "q")
    assert.equal(names(ui), "shop-local,[shop-staging]")
    await press(ui, "k", "enter")
    assert.equal(names(ui), "[shop-local],shop-staging")
    assert.equal(ui.stops(), 0)
    await press(ui, "k", "enter")
    assert.equal(ui.stops(), 1)
  })

  test("staying in the last one loses nothing in the first", async () => {
    const ui = await openTyped()
    await press(ui, "q", "k", "enter", "escape")
    assert.equal(ui.stops(), 0)
    const left: number[] = []
    ui.app.everyWorkspace(({ state }) => left.push(state.queue.changes.length))
    assert.deepEqual(left, [1, 1])
    await press(ui, "q")
    assert.equal(shownApp(ui).state.dialogs.length, 1)
  })

  test("remembers the connection that was on the screen", async () => {
    const ui = await openRows([local, staging])
    await press(ui, "g", "s")
    ui.app.detach()
    await ui.app.idle()
    const text = ui.services.files.contents.get(lastSessionPath(ui.services)) ?? ""
    assert.match(text, /"name":"shop-local"/)
  })
})
