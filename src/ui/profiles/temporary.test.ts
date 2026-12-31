import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createAgent } from "tui/agent"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { createFakeServices, type FakeServices } from "../../core/fakes/index.ts"
import { ConnectionError, type ConnectionTarget, type SessionOptions } from "../../core/index.ts"
import { Secret } from "../../pg/secret.ts"
import { openedDialog } from "../components/dialog.ts"
import { currentItem } from "../components/list.ts"
import { lastSessionPath } from "../last-session.ts"
import { takeOffer } from "./temporary.ts"

const secret = "s3cr3t-pw"
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
const selected = (ui: UiTest) => currentItem(ui.app.state.profiles.list)?.label
const hints = (ui: UiTest) => ui.terminal.screen().at(-1)?.trim() ?? ""

interface Options {
  readonly name?: string
  readonly target?: Partial<ConnectionTarget>
  readonly options?: SessionOptions
  readonly services?: FakeServices
  readonly columns?: number
  readonly rows?: number
}

/** Opens the app as `runUi` does with an offer: right after it starts. */
async function open(given: Options = {}): Promise<UiTest> {
  const { name = ".env", target = {}, options = {}, columns, rows } = given
  const services = given.services ?? createFakeServices()
  services.connections.password = secret
  const ui = openUiTest({ services, columns, rows })
  ui.app.run(async () =>
    takeOffer(ui.app, {
      temporary: {
        name,
        server: {
          target: {
            host: "db.internal",
            port: 5433,
            database: "shop",
            user: "ada",
            sslMode: "prefer",
            sslRootCert: null,
            readOnly: false,
            ...target,
          },
          password: new Secret(secret),
          options,
          warnings: [],
        },
      },
      problem: null,
    }),
  )
  await ui.settle()
  return ui
}

async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await ui.settle()
}

/** An earlier session on a profile of the repository. */
function after(name: string): FakeServices {
  const services = createFakeServices()
  const repository = services.config.directories.repo
  const session = { profile: { scope: "repo", name }, repository, table: null }
  services.files.contents.set(lastSessionPath(services), JSON.stringify(session))
  return services
}

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`it is offered, then connects with Enter, at ${columns}x${rows}`, async () => {
    const ui = await open({ name: "DATABASE_URL", columns, rows })
    assert.equal(ui.app.state.focus, "profiles")
    assert.equal(selected(ui), "DATABASE_URL")
    assert.match(ui.screen(), /○ DATABASE_URL +temp │/)
    assert.match(ui.screen(), /not connected/)
    assert.deepEqual(ui.services.connections.opened, [])
    assert.deepEqual(messages(ui), [
      "DATABASE_URL leads to ada@db.internal:5433/shop. Open it to connect.",
    ])
    await press(ui, "enter")
    assert.match(ui.screen(), /● DATABASE_URL +temp │/)
    assert.match(ui.screen(), /db\.internal\/shop {2}/)
    assert.deepEqual(messages(ui), [])
    await press(ui, "x")
    assert.match(ui.screen(), /○ DATABASE_URL +temp │/)
  })
}

describe("among the saved profiles", () => {
  test("it is the last one, and the cursor goes to the last one used first", async () => {
    const ui = await open({ services: after("shop-staging") })
    assert.equal(selected(ui), "shop-staging")
    assert.deepEqual(messages(ui), [])
    await press(ui, "G")
    assert.equal(selected(ui), ".env")
  })

  test("it has the cursor when the last one used is gone, and when there is none", async () => {
    assert.equal(selected(await open({ services: after("gone") })), ".env")
    const services = createFakeServices()
    services.config.profiles.items = []
    const ui = await open({ services })
    assert.equal(selected(ui), ".env")
    assert.doesNotMatch(ui.screen(), /No profiles yet/)
  })

  test("it is still there when they cannot be read", async () => {
    const services = createFakeServices()
    services.config.profiles.failNext(new Error("The disk is gone."))
    const ui = await open({ services })
    assert.match(ui.screen(), /○ \.env/)
    await press(ui, "enter")
    assert.match(ui.screen(), /● \.env/)
  })

  test("one of the same name is another one", async () => {
    const services = createFakeServices()
    const [first] = services.config.profiles.items
    assert.ok(first)
    services.config.profiles.items = [{ ...first, name: ".env" }]
    services.secrets.fallback = { password: secret, source: "pgpass" }
    const ui = await open({ services })
    await press(ui, "g", "g", "enter")
    assert.equal(ui.app.state.profile?.scope, "repo")
    assert.match(ui.screen(), /● \.env +repo/)
    assert.match(ui.screen(), /○ \.env +temp/)
  })
})

test("Enter goes back to its database, or says that it is open", async () => {
  const ui = await open()
  await press(ui, "enter")
  await press(ui, "enter")
  assert.equal(messages(ui).at(-1), "Already connected to db.internal/shop.")
  ui.press(":")
  ui.terminal.type("db postgres")
  await press(ui, "enter")
  assert.equal(ui.services.connections.current?.target.database, "postgres")
  assert.match(ui.screen(), /● \.env/)
  await press(ui, "enter")
  assert.equal(ui.services.connections.current?.target.database, "shop")
})

test("a failure is explained, and can be tried again", async () => {
  const services = createFakeServices()
  services.connections.failNext(new ConnectionError("unreachable", "The host does not answer."))
  const ui = await open({ services })
  await press(ui, "enter")
  assert.match(ui.screen(), /Could not connect to db\.internal\/shop/)
  await press(ui, "enter")
  assert.match(ui.screen(), /● \.env/)
})

test("its password is kept nowhere: files, keychain, state, screen, messages, agents", async () => {
  const ui = await open()
  await press(ui, "enter")
  assert.equal(ui.app.state.profile?.name, "db.internal/shop")
  assert.deepEqual(ui.app.state.dialogs, [])
  await press(ui, "y")
  const texts = [
    ui.screen(),
    JSON.stringify(ui.app.state),
    JSON.stringify(createAgent(ui.terminal).snapshot()),
  ]
  await press(ui, "escape")
  ui.services.secrets.set = () => assert.fail("The keychain was written.")
  ui.app.detach()
  await ui.app.idle()
  texts.push(JSON.stringify([...ui.services.files.contents]))
  for (const text of texts) {
    assert.doesNotMatch(text, /s3cr/)
  }
  assert.deepEqual([...ui.services.files.contents], [])
})

describe("saving it", () => {
  test("takes a duplicate, whose form has everything but the password", async () => {
    const ui = await open()
    const count = ui.services.config.profiles.items.length
    assert.match(hints(ui), /duplicate/)
    assert.doesNotMatch(hints(ui), /edit|delete/)
    await press(ui, "y")
    const dialog = openedDialog(ui.app.state)
    assert.ok(dialog?.kind === "form")
    assert.equal(dialog.title, "Save .env")
    assert.match(ui.screen(), /asked when connecting/)
    await press(ui, "enter")
    const { items } = ui.services.config.profiles
    assert.equal(items.length, count + 1)
    const { scope, name, host, port, database, user } = items.at(-1) ?? {}
    assert.deepEqual(
      [scope, name, host, port, database, user],
      ["repo", "shop", "db.internal", 5433, "shop", "ada"],
    )
    assert.equal(selected(ui), "shop")
    assert.match(ui.screen(), /○ \.env/)
  })

  test("names what a profile cannot keep", async () => {
    const ui = await open({
      target: { sslMode: "verify-full", sslRootCert: "certs/ca.pem" },
      options: { timeoutMs: 5000, serverOptions: "-c geqo=off" },
    })
    await press(ui, "y")
    const dialog = openedDialog(ui.app.state)
    assert.ok(dialog?.kind === "form")
    assert.equal(
      dialog.note?.text,
      "Its sslrootcert was left out: write the whole path. A profile cannot keep connect_timeout, options.",
    )
    assert.match(ui.screen(), /Its sslrootcert was left out/)
  })

  test("is what the keys that change a profile say", async () => {
    for (const keys of [["e"], ["d", "d"]]) {
      const ui = await open()
      await press(ui, ...keys)
      assert.deepEqual(ui.app.state.dialogs, [])
      assert.equal(
        messages(ui).at(-1),
        ".env is not a saved profile. Duplicate it to save it as one.",
      )
    }
  })
})

test("what is wrong is a message, and there is no row", async () => {
  const ui = openUiTest()
  ui.app.run(async () =>
    takeOffer(ui.app, { temporary: null, problem: "The DATABASE_URL of .env was not used." }),
  )
  await ui.settle()
  assert.deepEqual(messages(ui), ["The DATABASE_URL of .env was not used."])
  assert.doesNotMatch(ui.screen(), /temp │/)
  assert.equal(selected(ui), "shop-local")
})
