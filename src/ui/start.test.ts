import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createAgent } from "tui/agent"
import { openUiTest, type UiTest } from "../../test/helpers/ui.ts"
import { createFakeServices, type FakeServices, sampleProfiles } from "../core/fakes/index.ts"
import { ConnectionError } from "../core/index.ts"
import { Secret } from "../pg/secret.ts"
import { currentItem } from "./components/list.ts"
import type { UnsavedServer } from "./session.ts"
import { openStart, type Start } from "./start.ts"

const secret = "s3cr3t-pw"
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
const prose = (ui: UiTest) => ui.screen().replace(/[│╭╮╰╯─\s]+/g, " ")

function profileNamed(name: string): Start {
  const profile = sampleProfiles.find((one) => one.name === name)
  assert.ok(profile)
  return { kind: "profile", profile }
}

function server(changes: Partial<UnsavedServer> = {}): Start {
  return {
    kind: "server",
    server: {
      target: {
        host: "db.internal",
        port: 5433,
        database: "shop",
        user: "ada",
        sslMode: "prefer",
        sslRootCert: null,
        readOnly: false,
      },
      password: null,
      options: {},
      warnings: [],
      ...changes,
    },
  }
}

/** Opens the app as `runUi` does: the first thing it does is not awaited. */
function openOn(start: Start, services = createFakeServices(), columns = 80, rows = 24): UiTest {
  const ui = openUiTest({ services, columns, rows })
  ui.app.run(() => openStart(ui.app, start))
  return ui
}

/** Everything that was written, in files and in the keychain. */
async function written({ files, secrets }: FakeServices): Promise<string> {
  const kept = await Promise.all(
    (["repo", "user"] as const).map((scope) => secrets.get({ scope, name: "db.internal/shop" })),
  )
  return JSON.stringify([[...files.contents], kept])
}

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`a profile opens connected, on the Schema panel, at ${columns}x${rows}`, async () => {
    const ui = openOn(profileNamed("shop-staging"), undefined, columns, rows)
    await ui.settle()
    assert.equal(ui.app.state.focus, "schema")
    assert.equal(ui.app.state.profile?.name, "shop-staging")
    assert.match(ui.screen(), /● shop-staging/)
    assert.equal(currentItem(ui.app.state.profiles.list)?.id, "repo/shop-staging")
    assert.deepEqual(messages(ui), [])
  })

  test(`a URL opens connected, on the Schema panel, at ${columns}x${rows}`, async () => {
    const ui = openOn(server(), undefined, columns, rows)
    await ui.settle()
    assert.equal(ui.app.state.focus, "schema")
    assert.match(ui.screen(), /db\.internal\/shop {2}ada@db\.internal:5433\/shop/)
    // It is none of the saved ones.
    assert.doesNotMatch(ui.screen(), /●/)
  })
}

describe("a start that fails", () => {
  const refused = () => new ConnectionError("unreachable", "The host refused the connection.")

  test("goes to the profiles once the user gives up", async () => {
    const services = createFakeServices()
    services.connections.failNext(refused())
    const ui = openOn(profileNamed("shop-staging"), services)
    await ui.settle()
    assert.match(prose(ui), /Could not connect to shop-staging/)
    ui.press("escape")
    await ui.settle()
    assert.equal(ui.app.state.focus, "profiles")
    ui.press("enter")
    await ui.settle()
    assert.equal(ui.app.state.profile?.name, "shop-staging")
  })

  test("goes there after Ctrl+c too, and nowhere when the user moved", async () => {
    for (const [keys, focus] of [
      [[], "profiles"],
      [["g", "6"], "results"],
    ] as const) {
      const services = createFakeServices()
      services.connections.pause()
      const ui = openOn(server(), services)
      while (ui.app.state.busy.length === 0) {
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      ui.press(...keys, "ctrl+c")
      await ui.settle()
      assert.equal(ui.app.state.focus, focus)
      assert.equal(ui.app.state.profile, null)
      assert.deepEqual(messages(ui), [])
    }
  })

  test("can be tried again with the same password of the URL", async () => {
    const services = createFakeServices()
    services.connections.password = secret
    services.connections.failNext(refused())
    const ui = openOn(server({ password: new Secret(secret) }), services)
    await ui.settle()
    ui.press("enter")
    await ui.settle()
    assert.equal(ui.app.state.profile?.name, "db.internal/shop")
  })
})

describe("the password of a URL", () => {
  test("is used, and kept nowhere: files, keychain, state, screen, agents", async () => {
    const services = createFakeServices()
    services.connections.password = secret
    const ui = openOn(server({ password: new Secret(secret) }), services)
    await ui.settle()
    assert.equal(ui.app.state.profile?.name, "db.internal/shop")
    assert.deepEqual(ui.app.state.dialogs, [])
    ui.press(":", "up")
    for (const text of [
      ui.screen(),
      JSON.stringify(ui.app.state),
      JSON.stringify(createAgent(ui.terminal).snapshot()),
    ]) {
      assert.doesNotMatch(text, /s3cr/)
    }
    ui.app.detach()
    await ui.app.idle()
    // Not even where it was connected to.
    assert.equal(await written(services), "[[],[null,null]]")
  })

  test("when it is refused, another one is asked and not offered to the keychain", async () => {
    const services = createFakeServices()
    services.connections.password = secret
    const ui = openOn(server({ password: new Secret("wrong") }), services)
    await ui.settle()
    assert.match(prose(ui), /The server refused the password of the URL: password authentication/)
    ui.terminal.type(secret)
    ui.press("enter")
    await ui.settle()
    assert.equal(ui.app.state.profile?.name, "db.internal/shop")
    assert.deepEqual(ui.app.state.dialogs, [])
    assert.equal(await written(services), "[[],[null,null]]")
  })

  test("when there is none, PGPASSWORD and pgpass are looked at, but not the keychain", async () => {
    const services = createFakeServices()
    services.connections.password = secret
    services.secrets.fallback = { password: secret, source: "environment" }
    services.secrets.get = () => assert.fail("The keychain was read.")
    const ui = openOn(server(), services)
    await ui.settle()
    assert.equal(ui.app.state.profile?.name, "db.internal/shop")
  })
})

test("a URL leaves the last session as it was", async () => {
  const services = createFakeServices()
  const first = openOn(profileNamed("shop-prod"), services)
  await first.settle()
  first.app.detach()
  await first.app.idle()
  const before = await written(services)
  const second = openOn(server(), services)
  await second.settle()
  second.app.detach()
  await second.app.idle()
  assert.equal(await written(services), before)
})

test("the options of the URL reach the connection, and its warnings the user", async () => {
  const services = createFakeServices()
  const connect = services.connections.connect.bind(services.connections)
  const received: unknown[] = []
  services.connections.connect = (target, password, options) => {
    received.push(options?.timeoutMs, options?.applicationName, options?.serverOptions)
    return connect(target, password, options)
  }
  const options = { timeoutMs: 5000, applicationName: "job", serverOptions: "-c geqo=off" }
  const ui = openOn(server({ options, warnings: ["keepalives was ignored."] }), services)
  await ui.settle()
  assert.deepEqual(received, [5000, "job", "-c geqo=off"])
  assert.deepEqual(messages(ui), ["keepalives was ignored."])
})

test("Enter on a profile leaves the server of a URL, and x disconnects from it", async () => {
  const ui = openOn(server())
  await ui.settle()
  ui.press("g", "1", "x")
  await ui.settle()
  assert.deepEqual(messages(ui), ["Disconnected from db.internal/shop."])
  ui.press("enter")
  await ui.settle()
  assert.equal(ui.app.state.profile?.name, "shop-local")
})
