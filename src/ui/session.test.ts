import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createAgent } from "tui/agent"
import { openUiTest, shownTheme, type UiTest } from "../../test/helpers/ui.ts"
import { createFakeServices, type FakeServices } from "../core/fakes/index.ts"
import { ConnectionError, PgError } from "../core/index.ts"
import { openObject } from "./actions.ts"
import { openSample } from "./demo.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/session.test.ts
const asText = { serializers: [(value: string) => value] }

const sizes = [
  [80, 24],
  [160, 50],
] as const

const secret = "s3cr3t-pw"
const local = { scope: "repo", name: "shop-local" } as const

const hints = (ui: UiTest) => ui.terminal.screen().at(-1)?.trim() ?? ""
const status = (ui: UiTest) => ui.terminal.screen().at(-2)?.trim() ?? ""
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
/** The screen as one line, without the borders, to find a sentence that was wrapped. */
const prose = (ui: UiTest) => ui.screen().replace(/[│╭╮╰╯─\s]+/g, " ")
const unreachable = () =>
  new ConnectionError(
    "unreachable",
    "localhost:5432 refused the connection. Check that PostgreSQL is running there, and the port.",
  )

/** Opens the app on a server that asks for the password `secret`. */
async function openLocked(options: { columns?: number; rows?: number } = {}) {
  const services = createFakeServices()
  services.connections.password = secret
  const ui = openUiTest({ ...options, services })
  await ui.settle()
  return { ui, services }
}

/** Presses keys, then waits for what they started. */
async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await ui.settle()
}

/** Types a password in the prompt, and sends it. */
async function answer(ui: UiTest, password: string): Promise<void> {
  ui.terminal.type(password)
  await press(ui, "enter")
}

function assertNotConnected(
  ui: UiTest,
  services: FakeServices,
  connecting: string | null = null,
): void {
  assert.equal(ui.app.state.profile, null)
  assert.equal(ui.app.state.session.connection, null)
  assert.equal(ui.app.state.session.connecting, connecting)
  assert.equal(services.connections.current, null)
  assert.match(status(ui), /not connected/)
  assert.doesNotMatch(ui.screen(), /●/)
}

for (const [columns, rows] of sizes) {
  describe(`at ${columns}x${rows}`, () => {
    test("Enter connects: the panel and the status line show it", async (t) => {
      const ui = openUiTest({ columns, rows })
      await ui.settle()
      ui.press("G", "enter")
      assert.match(hints(ui), /Connecting to shop-prod · Ctrl\+c cancel$/)
      await ui.settle()
      t.assert.snapshot(ui.screen(), asText)
      assert.match(ui.screen(), /● shop-prod +RO user/)
      assert.match(status(ui), /shop-prod {3}READ-ONLY {3}postgres@db\.example\.com:5432\/shop/)
      assert.equal(ui.services.connections.current?.target.readOnly, true)
      assert.deepEqual(messages(ui), [])
    })

    test("each step of a login with a password is explained", async (t) => {
      const { ui, services } = await openLocked({ columns, rows })
      await press(ui, "enter")
      t.assert.snapshot(ui.screen(), asText)
      await answer(ui, "wrong")
      t.assert.snapshot(ui.screen(), asText)
      await answer(ui, secret)
      t.assert.snapshot(ui.screen(), asText)
      await press(ui, "escape")
      services.connections.failNext(unreachable())
      await press(ui, "j", "enter")
      t.assert.snapshot(ui.screen(), asText)
    })
  })
}

describe("the password", () => {
  test("comes from the keychain without a question", async () => {
    const { ui, services } = await openLocked()
    await services.secrets.set(local, secret)
    await press(ui, "enter")
    assert.equal(ui.app.state.profile?.name, "shop-local")
    assert.deepEqual(ui.app.state.dialogs, [])
  })

  test("comes from the environment or pgpass, and is then not offered to the keychain", async () => {
    for (const source of ["environment", "pgpass"] as const) {
      const { ui, services } = await openLocked()
      services.secrets.fallback = { password: secret, source }
      await press(ui, "enter")
      assert.equal(ui.app.state.profile?.name, "shop-local")
      assert.deepEqual(ui.app.state.dialogs, [])
    }
  })

  test("is asked when none is found, and only when the server wants one", async () => {
    const { ui } = await openLocked()
    await press(ui, "enter")
    assert.match(ui.screen(), /Password for shop-local/)
    assert.match(prose(ui), /postgres@localhost:5432\/shop asks for a password\./)
    await answer(ui, secret)
    assert.match(ui.screen(), /● shop-local/)
  })

  test("a wrong one is asked again with the message of the server, as often as needed", async () => {
    const { ui, services } = await openLocked()
    await press(ui, "enter")
    for (const wrong of ["wrong", "wrong again"]) {
      await answer(ui, wrong)
      assert.match(
        prose(ui),
        /The server refused this password: password authentication failed for user "postgres"\./,
      )
      assertNotConnected(ui, services, "shop-local")
    }
    await answer(ui, secret)
    assert.equal(ui.app.state.profile?.name, "shop-local")
  })

  test("a wrong one that was found says where it came from", async () => {
    for (const [source, name] of [
      ["keychain", "the password of the system keychain"],
      ["environment", "the password of PGPASSWORD"],
      ["pgpass", "the password of the pgpass file"],
    ] as const) {
      const { ui, services } = await openLocked()
      if (source === "keychain") {
        await services.secrets.set(local, "old")
      } else {
        services.secrets.fallback = { password: "old", source }
      }
      await press(ui, "enter")
      assert.ok(prose(ui).includes(`The server refused ${name}: password auth`), source)
      await answer(ui, secret)
      await press(ui, "enter")
      assert.equal(await services.secrets.get(local), secret, source)
    }
  })

  test("Escape gives up without connecting", async () => {
    const { ui, services } = await openLocked()
    await press(ui, "enter")
    await press(ui, "escape")
    assertNotConnected(ui, services)
    assert.deepEqual(messages(ui), [])
  })

  test("is never on the screen, in the snapshot of an agent or in the state", async () => {
    const { ui, services } = await openLocked()
    const agent = createAgent(ui.terminal)
    const check = (step: string) => {
      assert.doesNotMatch(ui.screen(), /s3cr|wr0ng/, step)
      assert.doesNotMatch(JSON.stringify(agent.snapshot()), /s3cr|wr0ng/, step)
    }
    const checkState = (step: string) => {
      check(step)
      assert.doesNotMatch(JSON.stringify(ui.app.state), /s3cr|wr0ng/, step)
    }
    await press(ui, "enter")
    ui.terminal.type("wr0ng")
    check("while a wrong one is typed")
    await press(ui, "enter")
    checkState("refused")
    ui.terminal.type(secret)
    check("while it is typed")
    ui.press("enter")
    checkState("connecting")
    await ui.settle()
    checkState("offered to the keychain")
    ui.press("enter")
    checkState("saving")
    await ui.settle()
    checkState("connected")
    assert.equal(await services.secrets.get(local), secret)
    await press(ui, "x")
    await press(ui, "enter")
    checkState("connected with the keychain")
    services.connections.failNext(unreachable())
    await press(ui, "j", "enter")
    checkState("failed")
  })
})

describe("the keychain offer", () => {
  test("saves the password that worked", async () => {
    const { ui, services } = await openLocked()
    await press(ui, "enter")
    await answer(ui, secret)
    assert.match(prose(ui), /Save the password\?.*\[ Save \] Not now/)
    // Already connected behind the question.
    assert.match(status(ui), /shop-local/)
    await press(ui, "enter")
    assert.equal(await services.secrets.get(local), secret)
    assert.deepEqual(messages(ui), ["The password of shop-local is saved in the system keychain."])
  })

  for (const key of ["n", "escape"]) {
    test(`declined with ${key}, is not made again for that profile in the session`, async () => {
      const { ui, services } = await openLocked()
      await press(ui, "enter")
      await answer(ui, secret)
      await press(ui, key)
      assert.equal(await services.secrets.get(local), null)
      for (let again = 0; again < 2; again++) {
        await press(ui, "x")
        await press(ui, "enter")
        assert.match(ui.screen(), /Password for shop-local/)
        await answer(ui, secret)
        assert.deepEqual(ui.app.state.dialogs, [])
        assert.equal(ui.app.state.profile?.name, "shop-local")
      }
      // Another password is another question.
      await press(ui, "j", "enter")
      await answer(ui, secret)
      assert.match(prose(ui), /Keep the password of shop-staging/)
    })
  }

  test("is not made without a keychain, which is said once", async () => {
    const { ui, services } = await openLocked()
    services.secrets.state = { available: false, reason: "The keychain is locked." }
    for (const keys of [["enter"], ["j", "enter"]]) {
      await press(ui, ...keys)
      await answer(ui, secret)
      assert.deepEqual(ui.app.state.dialogs, [])
    }
    assert.equal(ui.app.state.profile?.name, "shop-staging")
    assert.deepEqual(messages(ui), ["The password cannot be saved. The keychain is locked."])
  })

  test("a keychain that refuses is reported, and the connection stays", async () => {
    const { ui, services } = await openLocked()
    await press(ui, "enter")
    await answer(ui, secret)
    services.secrets.failNext(new Error("The keychain is locked"))
    await press(ui, "enter")
    assert.deepEqual(messages(ui), ["The password was not saved. The keychain is locked."])
    assert.equal(ui.app.state.profile?.name, "shop-local")
  })
})

describe("a failure", () => {
  test("of the network is explained, and can be tried again", async () => {
    const services = createFakeServices()
    const ui = openUiTest({ services })
    await ui.settle()
    services.connections.failNext(unreachable())
    services.connections.failNext(unreachable())
    await press(ui, "enter")
    assert.match(prose(ui), /Could not connect to shop-local/)
    assert.match(prose(ui), /localhost:5432 refused .* running there, and the port\./)
    await press(ui, "enter")
    assert.match(prose(ui), /Could not connect to shop-local/)
    await press(ui, "enter")
    assert.match(ui.screen(), /● shop-local/)
  })

  test("closed without another try leaves the app not connected", async () => {
    const services = createFakeServices()
    const ui = openUiTest({ services })
    await ui.settle()
    services.connections.failNext(unreachable())
    await press(ui, "enter")
    await press(ui, "escape")
    assertNotConnected(ui, services)
  })

  test("reported by the server shows its message, on one line and without control characters", async () => {
    const services = createFakeServices()
    const ui = openUiTest({ services })
    await ui.settle()
    const message = "database\n  \x1b[2Jshop is starting up"
    services.connections.failNext(new PgError({ severity: "FATAL", code: "57P03", message }))
    await press(ui, "enter")
    assert.match(
      prose(ui),
      /The server refused the connection: database \\x1b\[2Jshop is starting up\. /,
    )
    // Not a question of password.
    assert.doesNotMatch(ui.screen(), /Password for/)
  })
})

describe("Ctrl+c while connecting", () => {
  test("cancels the wait for the server", async () => {
    const services = createFakeServices()
    const ui = openUiTest({ services })
    await ui.settle()
    services.connections.pause()
    await wait(ui, "enter")
    assert.match(hints(ui), /Connecting to shop-local · Ctrl\+c cancel$/)
    await press(ui, "ctrl+c")
    assertNotConnected(ui, services)
    assert.deepEqual(messages(ui), [])
    services.connections.resume()
    await press(ui, "enter")
    assert.match(ui.screen(), /● shop-local/)
  })

  test("cancels the wait for the keychain, whose answer is then ignored", async () => {
    const services = createFakeServices()
    const ui = openUiTest({ services })
    await ui.settle()
    services.secrets.pause()
    await wait(ui, "enter")
    await press(ui, "ctrl+c")
    services.secrets.resume()
    await ui.settle()
    assertNotConnected(ui, services)
    assert.deepEqual(services.connections.opened, [])
  })
})

/** Presses keys that start something a fake holds back, and lets it reach the fake. */
async function wait(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await new Promise<void>((resolve) => setImmediate(resolve))
  ui.terminal.settle()
}

describe("one connection at a time", () => {
  test("connecting to another profile closes the previous connection", async () => {
    const ui = openUiTest()
    await ui.settle()
    await press(ui, "enter")
    await press(ui, "j", "enter")
    const [first, second] = ui.services.connections.opened
    assert.equal(first?.closed, true)
    assert.equal(second?.closed, false)
    assert.match(ui.screen(), /○ shop-local.*\n.*● shop-staging/)
    assert.match(status(ui), /shop-staging {2}postgres@staging\.internal:5432\/shop/)
  })

  test("a failed or cancelled switch keeps the current connection", async () => {
    const ui = openUiTest()
    await ui.settle()
    await press(ui, "enter")
    const { connections } = ui.services
    const current = connections.current
    connections.failNext(unreachable())
    await press(ui, "j", "enter")
    await press(ui, "escape")
    connections.pause()
    await wait(ui, "enter")
    await press(ui, "ctrl+c")
    assert.equal(connections.current, current)
    assert.equal(ui.app.state.profile?.name, "shop-local")
  })

  test("a second Enter while connecting starts nothing", async () => {
    const ui = openUiTest()
    await ui.settle()
    ui.services.connections.pause()
    await wait(ui, "enter")
    await wait(ui, "j", "enter")
    assert.match(messages(ui).join(), /still connecting to shop-local\. Cancel it first/)
    ui.services.connections.resume()
    await ui.settle()
    assert.equal(ui.services.connections.opened.length, 1)
    assert.equal(ui.app.state.profile?.name, "shop-local")
  })

  test("Enter on the connected profile keeps the connection", async () => {
    const ui = openUiTest()
    await ui.settle()
    await press(ui, "enter")
    await press(ui, "enter")
    assert.equal(ui.services.connections.opened.length, 1)
    assert.deepEqual(messages(ui), ["Already connected to shop-local."])
  })

  test("a repository profile and a user profile of the same name are not confused", async () => {
    const services = createFakeServices()
    const [profile] = services.config.profiles.items
    assert.ok(profile)
    services.config.profiles.items = [profile, { ...profile, scope: "user" }]
    const ui = openUiTest({ services })
    await ui.settle()
    await press(ui, "j", "enter")
    assert.match(ui.screen(), /○ shop-local +repo.*\n.*● shop-local +user/)
    await press(ui, "k", "enter")
    assert.match(ui.screen(), /● shop-local +repo.*\n.*○ shop-local +user/)
  })

  test("what was read from the previous database is gone, the SQL text is not", async () => {
    const ui = openUiTest()
    await ui.settle()
    ui.app.run(() => openSample(ui.app))
    await ui.settle()
    assert.equal(ui.app.state.open?.kind, "table")
    await press(ui, "g", "1", "j", "enter")
    assert.equal(ui.app.state.profile?.name, "shop-staging")
    assert.equal(ui.app.state.grid, null)
    assert.equal(ui.app.state.open, null)
    assert.match(ui.screen(), /FROM public\.orders;|FROM "public"\."orders";/)
    assert.deepEqual(messages(ui), [])
  })

  test("a search typed in rows that go gives the keys back, one typed in a list goes on", async () => {
    for (const [panel, kept] of [
      ["6", false],
      ["1", true],
    ] as const) {
      const ui = openUiTest()
      await ui.settle()
      ui.app.run(() => openSample(ui.app))
      await ui.settle()
      ui.services.connections.pause()
      await wait(ui, "g", "1", "j", "enter", "g", panel, "/")
      ui.terminal.type("shop")
      assert.match(status(ui), /^COMMAND/, panel)
      ui.services.connections.resume()
      await ui.settle()
      assert.equal(ui.app.state.profile?.name, "shop-staging", panel)
      assert.equal(ui.app.state.searching !== null, kept, panel)
      assert.match(status(ui), kept ? /^COMMAND/ : /^NORMAL/, panel)
    }
  })
})

describe("the number of the connection", () => {
  /** The number of the connection, which the queue must have too. */
  const numberOf = (ui: UiTest) => {
    const { session, queue } = ui.app.state
    assert.equal(queue.connectionId, session.connectionId)
    return session.connectionId
  }

  test("is another one for each connection, and never comes back", async () => {
    const ui = openUiTest()
    await ui.settle()
    assert.equal(numberOf(ui), 0)
    await press(ui, "enter")
    const seen = [numberOf(ui)]
    // Another database, back to the first one, another profile, then the first one again.
    for (const keys of [[":db postgres"], ["enter"], ["j", "enter"], ["x", "k", "enter"]]) {
      for (const key of keys) {
        if (key.startsWith(":")) {
          ui.press(":")
          ui.terminal.type(key.slice(1))
          await press(ui, "enter")
        } else {
          await press(ui, key)
        }
      }
      seen.push(numberOf(ui))
    }
    assert.equal(ui.services.connections.opened.length, 5)
    assert.ok(!seen.includes(0))
    assert.equal(new Set(seen).size, 5)
    // Another interface of the same program does not use them again.
    const other = openUiTest()
    await other.settle()
    await press(other, "enter")
    assert.ok(!seen.includes(numberOf(other)))
  })

  test("is 0 once disconnected", async () => {
    const ui = openUiTest()
    await ui.settle()
    await press(ui, "enter")
    await press(ui, "x")
    assert.equal(ui.app.state.session.connection, null)
    assert.equal(ui.app.state.session.connectionId, 0)
  })

  test("stays when the connection is lost and opens again, and so does the queue", async () => {
    const ui = openUiTest()
    await ui.settle()
    ui.app.run(() => openSample(ui.app))
    await ui.settle()
    ui.update(({ queue }) => {
      queue.insert({ schema: "public", name: "customers" })
    })
    const number = numberOf(ui)
    const { current } = ui.services.connections
    assert.ok(current)
    current.drop()
    await current.query("SELECT 1")
    assert.equal(current.reconnections, 1)
    assert.equal(ui.app.state.session.connection, current)
    assert.equal(numberOf(ui), number)
    assert.equal(ui.app.state.queue.changes.length, 1)
  })
})

describe("x in the Profiles panel", () => {
  test("disconnects, and says so", async () => {
    const ui = openUiTest()
    await ui.settle()
    assert.doesNotMatch(hints(ui), /disconnect/)
    await press(ui, "enter")
    assert.match(hints(ui), /x disconnect/)
    ui.update((state) => openObject(state, { kind: "query", title: "scratch" }))
    await press(ui, "x")
    assertNotConnected(ui, ui.services)
    assert.deepEqual(messages(ui), ["Disconnected from shop-local."])
    // A query is not tied to a connection.
    assert.equal(ui.app.state.open?.kind, "query")
  })

  test("says when there is nothing to disconnect", async () => {
    const ui = openUiTest()
    await ui.settle()
    await press(ui, "x")
    assert.deepEqual(messages(ui), ["Not connected."])
  })
})

describe("queued changes", () => {
  /** Opens the sample table, queues two changes and goes to the profiles. */
  async function openWithChanges() {
    const ui = openUiTest()
    await ui.settle()
    ui.app.run(() => openSample(ui.app))
    await ui.settle()
    const relation = { schema: "public", name: "customers" }
    ui.update(({ queue }) => {
      queue.insert(relation)
      queue.insert(relation)
    })
    await press(ui, "g", "1")
    return ui
  }

  for (const [name, keys, profile] of [
    ["switching", ["j", "enter"], "shop-staging"],
    ["disconnecting", ["x"], undefined],
  ] as const) {
    test(`${name} asks, and Enter keeps them and the connection`, async () => {
      for (const answer of ["enter", "escape"]) {
        const ui = await openWithChanges()
        const { current } = ui.services.connections
        await press(ui, ...keys)
        assert.match(prose(ui), /2 changes not written to the database yet\./)
        await press(ui, answer)
        assert.equal(ui.app.state.profile?.name, "shop-local")
        assert.equal(ui.app.state.session.connection, current)
        assert.equal(current?.closed, false)
        assert.equal(ui.app.state.queue.changes.length, 2)
        assert.notEqual(ui.app.state.grid, null)
        const open = ui.services.connections.opened.filter(({ closed }) => !closed)
        assert.equal(open.length, 1)
      }
    })

    test(`${name} drops them once agreed, and undo does not bring them back`, async () => {
      const ui = await openWithChanges()
      await press(ui, ...keys)
      await press(ui, "y")
      assert.equal(ui.app.state.profile?.name, profile)
      assert.deepEqual(ui.app.state.queue.changes, [])
      assert.deepEqual(ui.app.state.sources, [])
      await press(ui, "g", "3", "u")
      assert.deepEqual(ui.app.state.queue.changes, [])
    })
  }

  test("a switch that fails does not ask, and keeps them", async () => {
    const ui = await openWithChanges()
    ui.services.connections.failNext(unreachable())
    await press(ui, "j", "enter")
    assert.match(prose(ui), /Could not connect to shop-staging/)
    await press(ui, "escape")
    assert.equal(ui.app.state.queue.changes.length, 2)
  })
})

test("the warnings of the connection are shown", async () => {
  const services = createFakeServices()
  const connect = services.connections.connect.bind(services.connections)
  services.connections.connect = async (target, password, options) => {
    const connection = await connect(target, password, options)
    services.connections.current?.warnings.push("The password was sent without encryption.")
    return connection
  }
  const ui = openUiTest({ services })
  await ui.settle()
  await press(ui, "enter")
  assert.match(status(ui), /The password was sent without encryption\.$/)
})

test("the status line drops what it says of the server before anything else", async () => {
  const ui = openUiTest({ columns: 160, rows: 50 })
  await ui.settle()
  await press(ui, "enter")
  const full = "NORMAL  shop-local  postgres@localhost:5432/shop · PostgreSQL 18.1"
  assert.equal(status(ui), full)
  const at = ui.terminal.find("postgres@")
  assert.ok(at)
  assert.equal(ui.terminal.cell(at.x, at.y).fg, shownTheme.muted)
  ui.terminal.resize(60, 16)
  assert.equal(status(ui), "NORMAL  shop-local  postgres@localhost:5432/shop")
  ui.update((state) =>
    openObject(state, { kind: "table", relation: { schema: "public", name: "order_items" } }),
  )
  assert.equal(status(ui), "NORMAL  shop-local › public.order_items")
})

describe("leaving the interface", () => {
  test("closes the connection", async () => {
    const ui = openUiTest()
    await ui.settle()
    await press(ui, "enter")
    ui.app.detach()
    await ui.app.idle()
    assert.equal(ui.services.connections.current, null)
  })

  test("cancels a connection that is opening", async () => {
    const ui = openUiTest()
    await ui.settle()
    ui.services.connections.pause()
    await wait(ui, "enter")
    ui.app.detach()
    await ui.app.idle()
    assert.deepEqual(ui.services.connections.opened, [])
  })
})

describe("an open transaction", () => {
  /** Connects, opens a transaction from the editor and goes back to the profiles. */
  async function openTransaction(sql = "begin;") {
    const ui = openUiTest()
    await ui.settle()
    await press(ui, "enter")
    ui.update((state) => openObject(state, { kind: "query", title: "scratch" }, sql))
    await press(ui, "g", "5", "enter")
    await press(ui, "g", "1")
    ui.advance(5000)
    return ui
  }

  for (const [name, keys, profile] of [
    ["switching", ["j", "enter"], "shop-staging"],
    ["disconnecting", ["x"], undefined],
  ] as const) {
    test(`${name} asks first, and Enter stays`, async () => {
      const ui = await openTransaction()
      await press(ui, ...keys)
      assert.match(prose(ui), /A transaction is open\. Closing the connection to shop-local/)
      await press(ui, "enter")
      assert.equal(ui.app.state.profile?.name, "shop-local")
      assert.equal(ui.app.state.session.connection?.transactionState, "in-transaction")
      await press(ui, "k", ...keys)
      await press(ui, "y")
      assert.equal(ui.app.state.profile?.name, profile)
      assert.equal(ui.services.connections.opened[0]?.closed, true)
    })
  }

  test("quitting asks first, and rolls back before the interface closes", async () => {
    const ui = await openTransaction()
    await press(ui, "q")
    assert.match(prose(ui), /A transaction is open\. Quitting rolls it back/)
    await press(ui, "enter")
    assert.equal(ui.stops(), 0)
    await press(ui, "q")
    await press(ui, "y")
    assert.equal(ui.stops(), 1)
    assert.equal(ui.services.connections.current?.statements.at(-1), "ROLLBACK")
  })

  test("is not asked about once it is broken: nothing can be kept", async () => {
    const ui = await openTransaction()
    ui.services.connections.current?.failNext(new Error("broken"))
    ui.update((state) => openObject(state, { kind: "query", title: "scratch" }, "select 1"))
    await press(ui, "g", "5", "enter")
    assert.equal(ui.app.state.session.connection?.transactionState, "failed")
    await press(ui, "g", "1", "x")
    assert.equal(ui.app.state.profile, null)
  })
})

describe("a statement that is running", () => {
  test("keeps the connection: neither x nor another profile closes it", async () => {
    const ui = openUiTest()
    await ui.settle()
    await press(ui, "enter")
    ui.update((state) => openObject(state, { kind: "query", title: "scratch" }, "select 1"))
    const { current } = ui.services.connections
    current?.pause()
    await wait(ui, "g", "5", "enter")
    await wait(ui, "g", "1", "x")
    await wait(ui, "j", "enter")
    assert.deepEqual(messages(ui), [
      "A statement is running on shop-local. Cancel it first, or wait for it to end.",
    ])
    assert.equal(ui.services.connections.opened.length, 1)
    current?.resume()
    await ui.settle()
    assert.equal(ui.app.state.session.connection?.closed, false)
    assert.equal(ui.app.state.run.results.length, 1)
  })

  test("that starts while another profile connects keeps the connection too", async () => {
    const ui = openUiTest()
    await ui.settle()
    await press(ui, "enter")
    ui.update((state) => openObject(state, { kind: "query", title: "scratch" }, "select 1"))
    const { connections } = ui.services
    const { current } = connections
    connections.pause()
    await wait(ui, "j", "enter")
    current?.pause()
    await wait(ui, "g", "5", "enter")
    connections.resume()
    await wait(ui)
    current?.resume()
    await ui.settle()
    assert.equal(ui.app.state.profile?.name, "shop-local")
    assert.equal(current?.closed, false)
    assert.equal(connections.opened[1]?.closed, true)
  })
})
