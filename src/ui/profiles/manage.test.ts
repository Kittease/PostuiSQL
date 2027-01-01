import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createAgent } from "tui/agent"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { createFakeServices, type FakeServices } from "../../core/fakes/index.ts"
import { ConnectionError, type Profile, type Scope } from "../../core/index.ts"
import { openedDialog } from "../components/dialog.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/profiles/manage.test.ts
const asText = { serializers: [(value: string) => value] }

const sizes = [
  [80, 24],
  [160, 50],
] as const

const secret = "s3cr3t-pw"
const url = `postgres://ada:${secret}@db.example.com:5433/sales?sslmode=require`

const hints = (ui: UiTest) => ui.terminal.screen().at(-1)?.trim() ?? ""
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
/** The screen as one line, without the borders, to find a sentence that was wrapped. */
const prose = (ui: UiTest) => ui.screen().replace(/[│╭╮╰╯─\s]+/g, " ")
const saved = (ui: UiTest) =>
  ui.services.config.profiles.items.map(({ scope, name }) => `${scope}/${name}`)
const cursorOf = (ui: UiTest) => {
  const { items, list } = ui.app.state.profiles
  return items[list.cursor]?.name
}

async function open(options: { columns?: number; rows?: number; services?: FakeServices } = {}) {
  const ui = openUiTest(options)
  await ui.settle()
  return ui
}

/** Presses keys, then waits for what they started. */
async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await ui.settle()
}

/** Lets what runs behind an open form go on. */
async function tick(ui: UiTest): Promise<void> {
  for (let turn = 0; turn < 3; turn++) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  ui.terminal.settle()
}

function paste(ui: UiTest, text: string): void {
  ui.terminal.input(`\x1b[200~${text}\x1b[201~`)
}

/** Goes to a field of the form, and empties it when it is typed in. */
function goTo(ui: UiTest, name: string): void {
  const dialog = openedDialog(ui.app.state)
  assert.ok(dialog?.kind === "form", "no form is open")
  const at = dialog.fields.findIndex((field) => field.name === name)
  assert.ok(at >= 0, name)
  while (dialog.focused !== at) {
    ui.press("tab")
  }
  const field = dialog.fields[at]
  if (field !== undefined && field.options.length === 0) {
    ui.press("end", "ctrl+u")
  }
}

function fill(ui: UiTest, values: Readonly<Record<string, string>>): void {
  for (const [name, value] of Object.entries(values)) {
    goTo(ui, name)
    ui.terminal.type(value)
  }
}

/** Takes the next value of a choice until it is that one. */
function choose(ui: UiTest, name: string, label: string): void {
  goTo(ui, name)
  for (let tries = 0; !ui.screen().includes(`‹ ${label}`); tries++) {
    assert.ok(tries < 8, `${name} has no ${label}`)
    ui.press("l")
  }
}

function find(ui: UiTest, scope: Scope, name: string): Profile {
  const profile = ui.services.config.profiles.items.find(
    (item) => item.scope === scope && item.name === name,
  )
  assert.ok(profile, `${scope}/${name}`)
  return profile
}

for (const [columns, rows] of sizes) {
  test(`the form and the questions at ${columns}x${rows}`, async (t) => {
    const ui = await open({ columns, rows })
    t.assert.snapshot(ui.screen(), asText)
    await press(ui, "n")
    t.assert.snapshot(ui.screen(), asText)
    paste(ui, `${url}&connect_timeout=5`)
    t.assert.snapshot(ui.screen(), asText)
    ui.press("ctrl+t")
    await tick(ui)
    t.assert.snapshot(ui.screen(), asText)
    fill(ui, { name: "shop-prod" })
    await press(ui, "enter")
    t.assert.snapshot(ui.screen(), asText)
    await press(ui, "n", "escape", "d", "d")
    t.assert.snapshot(ui.screen(), asText)
  })
}

describe("the keys of the panel", () => {
  test("are in the hints, those about a profile only when there is one", async () => {
    const services = createFakeServices()
    const ui = await open({ columns: 160, rows: 50, services })
    assert.match(hints(ui), /n new · e edit · y duplicate · dd delete/)
    services.config.profiles.items = []
    const empty = await open({ columns: 160, rows: 50, services })
    assert.match(hints(empty), /n new/)
    assert.doesNotMatch(hints(empty), /edit|duplicate|delete/)
    await press(empty, "e", "y", "d", "d")
    assert.deepEqual(empty.app.state.dialogs, [])
  })

  test("n goes to the next match while the list is searched, and is new again after", async () => {
    const ui = await open()
    ui.press("/")
    ui.terminal.type("shop")
    ui.press("enter")
    const before = ui.app.state.profiles.list.cursor
    await press(ui, "n")
    assert.deepEqual(ui.app.state.dialogs, [])
    assert.notEqual(ui.app.state.profiles.list.cursor, before)
    assert.doesNotMatch(hints(ui), /n new/)
    await press(ui, "/", "escape", "n")
    assert.match(ui.screen(), /╭─ New profile ─/)
  })
})

describe("a new profile", () => {
  test("is saved with what was typed, and has the cursor", async () => {
    const ui = await open()
    await press(ui, "n")
    fill(ui, { name: " sales ", host: "10.0.0.7", port: "", database: "sales", user: "ada" })
    choose(ui, "sslMode", "verify-full")
    choose(ui, "readOnly", "yes")
    choose(ui, "scope", "your home directory")
    await press(ui, "enter")
    assert.deepEqual(find(ui, "user", "sales"), {
      scope: "user",
      name: "sales",
      host: "10.0.0.7",
      port: 5432,
      database: "sales",
      user: "ada",
      sslMode: "verify-full",
      sslRootCert: null,
      readOnly: true,
    })
    assert.deepEqual(ui.app.state.dialogs, [])
    assert.deepEqual(messages(ui), ["sales is saved in your home directory (…/ada/.postuisql)."])
    assert.equal(cursorOf(ui), "sales")
    assert.match(ui.screen(), /○ sales +RO user/)
  })

  test("goes to the repository by default only when it already has profiles", async () => {
    for (const [scope, label] of [
      ["repo", "the repository (…/shop/.postuisql)"],
      ["user", "your home directory (…/ada/.postuisql)"],
    ] as const) {
      const services = createFakeServices()
      const { profiles } = services.config
      profiles.items = profiles.items.filter((item) => scope === "repo" || item.scope === "user")
      const ui = await open({ services })
      await press(ui, "n")
      assert.ok(ui.screen().includes(`Save in      ‹ ${label} ›`), ui.screen())
    }
  })

  test("has the channel binding that was chosen, and none while it is the default", async () => {
    for (const [choice, expected] of [
      ["require", "require"],
      ["disable", "disable"],
      ["prefer", undefined],
    ] as const) {
      const ui = await open()
      await press(ui, "n")
      fill(ui, { name: "sales", database: "sales", user: "ada" })
      choose(ui, "channelBinding", choice)
      await press(ui, "enter")
      const profile = find(ui, "repo", "sales")
      assert.equal(profile.channelBinding, expected)
      assert.equal("channelBinding" in profile, expected !== undefined)
    }
  })

  test("takes the channel binding of a pasted URL, which an edit keeps", async () => {
    const ui = await open()
    await press(ui, "n")
    paste(ui, `${url}&channel_binding=require`)
    assert.match(ui.screen(), /SSL binding +‹ require ›/)
    await press(ui, "enter")
    // The question about the password.
    await press(ui, "escape")
    assert.equal(find(ui, "repo", "sales").channelBinding, "require")
    await press(ui, "e")
    assert.match(ui.screen(), /SSL binding +‹ require ›/)
    fill(ui, { host: "other.example.com" })
    await press(ui, "enter")
    const { host, channelBinding } = find(ui, "repo", "sales")
    assert.deepEqual([host, channelBinding], ["other.example.com", "require"])
  })

  test("can only go to the user scope in the home directory", async () => {
    const services = createFakeServices()
    services.config.directories = { ...services.config.directories, repo: null }
    services.config.profiles.items = []
    const ui = await open({ services })
    await press(ui, "n")
    goTo(ui, "scope")
    ui.press("l")
    assert.match(ui.screen(), /Save in +‹ your home directory/)
  })

  test("Escape leaves everything as it was", async () => {
    const ui = await open()
    const before = saved(ui)
    await press(ui, "n")
    paste(ui, url)
    await press(ui, "escape")
    assert.deepEqual(saved(ui), before)
    assert.deepEqual(messages(ui), [])
  })

  test("wrong values are explained on their field, and nothing is saved", async () => {
    for (const [name, value, reason] of [
      ["name", "", "This cannot be empty."],
      ["name", "a/b", "Use a name without a slash."],
      ["name", "shop-local", "This name is already used there."],
      ["host", "a,b", "Use a host name, an IP address or a path."],
      ["host", "", "This cannot be empty."],
      ["port", "0", "Use a number from 1 to 65535."],
      ["port", "65536", "Use a number from 1 to 65535."],
      ["port", "54a", "This must be a whole number."],
      ["database", "", "This cannot be empty."],
      ["user", " ", "This cannot be empty."],
    ] as const) {
      const ui = await open()
      const before = saved(ui)
      await press(ui, "n")
      fill(ui, { name: "sales", database: "sales", user: "ada" })
      fill(ui, { [name]: value })
      await press(ui, "enter")
      assert.ok(ui.screen().includes(reason), `${name} = "${value}"\n${ui.screen()}`)
      const dialog = openedDialog(ui.app.state)
      assert.equal(dialog?.kind === "form" && dialog.fields[dialog.focused]?.name, name)
      assert.deepEqual(saved(ui), before)
    }
  })

  test("the form comes back with its values when the profiles cannot be read", async () => {
    const ui = await open()
    await press(ui, "n")
    paste(ui, url)
    // The first call reads the names of the other scope.
    ui.services.config.profiles.failNext(new Error("The disk is full"))
    await press(ui, "enter")
    assert.match(prose(ui), /The profile was not saved\. The disk is full\./)
    assert.match(ui.screen(), /Host +db\.example\.com/)
    assert.match(ui.screen(), /Password +•{9}/)
    await press(ui, "enter")
    assert.equal(find(ui, "repo", "sales").port, 5433)
  })

  test("a name taken in the file since the list was read is refused", async () => {
    const ui = await open()
    const { profiles } = ui.services.config
    const [first] = profiles.items
    assert.ok(first)
    await press(ui, "n")
    fill(ui, { name: "late", database: "sales", user: "ada" })
    profiles.items = [...profiles.items, { ...first, name: "late" }]
    await press(ui, "enter")
    assert.match(prose(ui), /The profile was not saved\. The name late is already used\./)
    assert.equal(find(ui, "repo", "late").database, "shop")
  })
})

describe("the same name in the other scope", () => {
  for (const [scope, label, name, warning] of [
    ["repo", "the repository", "shop-prod", /Your home directory already has .* not use that one/],
    ["user", "your home", "shop-local", /The repository already has .* will not use this one/],
  ] as const) {
    test(`warns before saving in ${scope}, and can be accepted`, async () => {
      const ui = await open()
      await press(ui, "n")
      fill(ui, { name, database: "sales", user: "ada" })
      choose(ui, "scope", label)
      await press(ui, "enter")
      assert.match(prose(ui), warning)
      assert.equal(saved(ui).length, 3)
      await press(ui, "y")
      assert.equal(find(ui, scope, name).database, "sales")
      assert.equal(saved(ui).length, 4)
    })
  }

  test("declined, goes back to the form with what was typed", async () => {
    const ui = await open()
    await press(ui, "n")
    fill(ui, { name: "shop-prod", database: "sales", user: "ada" })
    await press(ui, "enter")
    await press(ui, "escape")
    assert.match(ui.screen(), /╭─ New profile ─/)
    assert.match(ui.screen(), /Database +sales/)
    assert.equal(saved(ui).length, 3)
    fill(ui, { name: "sales" })
    await press(ui, "enter")
    assert.equal(find(ui, "repo", "sales").user, "ada")
  })

  test("is not said again for an edit that keeps the name and the scope", async () => {
    const services = createFakeServices()
    const [first] = services.config.profiles.items
    assert.ok(first)
    services.config.profiles.items = [first, { ...first, scope: "user" }]
    const ui = await open({ services })
    await press(ui, "e")
    fill(ui, { host: "10.0.0.7" })
    await press(ui, "enter")
    assert.deepEqual(ui.app.state.dialogs, [])
    assert.equal(find(ui, "repo", "shop-local").host, "10.0.0.7")
    assert.equal(find(ui, "user", "shop-local").host, "localhost")
  })
})

describe("a pasted URL", () => {
  test("fills the form from any field, and its password goes to the keychain only", async () => {
    const ui = await open()
    const { secrets } = ui.services
    const agent = createAgent(ui.terminal)
    await press(ui, "n")
    goTo(ui, "readOnly")
    paste(ui, url)
    assert.match(ui.screen(), /› Name +sales/)
    assert.match(ui.screen(), /Host +db\.example\.com/)
    assert.match(ui.screen(), /Port +5433/)
    assert.match(ui.screen(), /Database +sales/)
    assert.match(ui.screen(), /User +ada/)
    assert.match(ui.screen(), /Password +•{9}/)
    assert.match(ui.screen(), /SSL mode +‹ require ›/)
    assert.doesNotMatch(ui.screen(), /s3cr/)
    assert.doesNotMatch(JSON.stringify(agent.snapshot()), /s3cr/)
    await press(ui, "enter")
    assert.match(prose(ui), /Keep the password of sales in the system keychain/)
    assert.doesNotMatch(JSON.stringify(ui.services.config.profiles.items), /s3cr/)
    assert.doesNotMatch(JSON.stringify(ui.app.state), /s3cr/)
    assert.equal(await secrets.get({ scope: "repo", name: "sales" }), null)
    await press(ui, "enter")
    assert.equal(await secrets.get({ scope: "repo", name: "sales" }), secret)
    assert.match(messages(ui).join(), /The password of sales is saved in the system keychain\./)
  })

  test("declined, the password is kept nowhere and the profile is saved", async () => {
    const ui = await open()
    await press(ui, "n")
    paste(ui, url)
    await press(ui, "enter")
    await press(ui, "n")
    const ref = { scope: "repo", name: "sales" } as const
    assert.equal(await ui.services.secrets.get(ref), null)
    assert.equal(find(ui, "repo", "sales").host, "db.example.com")
    assert.doesNotMatch(JSON.stringify(ui.app.state), /s3cr/)
    // The user types it again: it is another question.
    await press(ui, "e")
    fill(ui, { password: "other" })
    await press(ui, "enter")
    assert.match(prose(ui), /Keep the password of sales/)
  })

  test("without a keychain, says that the password is not saved", async () => {
    const ui = await open()
    ui.services.secrets.state = { available: false, reason: "There is no keychain." }
    await press(ui, "n")
    paste(ui, url)
    await press(ui, "enter")
    assert.deepEqual(ui.app.state.dialogs, [])
    assert.match(messages(ui).join(), /The password cannot be saved\. There is no keychain\./)
    assert.equal(find(ui, "repo", "sales").user, "ada")
  })

  test("with a mistake is explained without showing the password, and changes nothing", async () => {
    const ui = await open()
    await press(ui, "n")
    paste(ui, `postgres://ada:${secret}@db:99999/sales`)
    assert.match(prose(ui), /The port in the connection URL must be a whole number/)
    assert.match(ui.screen(), /Host +localhost/)
    assert.doesNotMatch(ui.screen(), /s3cr/)
  })

  test("keeps the certificate authorities, which have no field", async () => {
    const ui = await open()
    await press(ui, "n")
    paste(ui, "postgres://ada@db/sales?sslmode=verify-ca&sslrootcert=/etc/ca.pem")
    await press(ui, "enter")
    assert.equal(find(ui, "repo", "sales").sslRootCert, "/etc/ca.pem")
    await press(ui, "e")
    assert.match(prose(ui), /The server is checked against \/etc\/ca\.pem\./)
    fill(ui, { user: "eve" })
    await press(ui, "enter")
    assert.equal(find(ui, "repo", "sales").sslRootCert, "/etc/ca.pem")
    assert.equal(find(ui, "repo", "sales").user, "eve")
  })

  test("the authorities of the system go with a mode that does not use them", async () => {
    const ui = await open()
    await press(ui, "n")
    paste(ui, "postgres://ada@db/sales?sslrootcert=system")
    choose(ui, "sslMode", "disable")
    await press(ui, "enter")
    assert.equal(find(ui, "repo", "sales").sslMode, "disable")
    assert.equal(find(ui, "repo", "sales").sslRootCert, null)
  })
})

describe("a URL that is typed as the name", () => {
  for (const [columns, rows] of sizes) {
    for (const key of ["tab", "shift+tab", "down", "enter"]) {
      test(`fills the form on ${key} at ${columns}x${rows}`, async () => {
        const ui = await open({ columns, rows })
        await press(ui, "n")
        ui.terminal.type(url)
        assert.match(ui.screen(), /Host +localhost/)
        await press(ui, key)
        assert.match(ui.screen(), /› Name +sales/)
        assert.match(ui.screen(), /Host +db\.example\.com/)
        assert.match(ui.screen(), /Port +5433/)
        assert.match(ui.screen(), /Database +sales/)
        assert.match(ui.screen(), /User +ada/)
        assert.match(ui.screen(), /Password +•{9}/)
        assert.match(ui.screen(), /SSL mode +‹ require ›/)
        assert.match(prose(ui), /Filled from the URL\./)
        assert.doesNotMatch(ui.screen(), /s3cr|postgres:\/\/ada/)
        // Nothing is saved before the user has seen the values.
        assert.ok(!saved(ui).includes("repo/sales"))
        await press(ui, "enter")
        await press(ui, "n")
        assert.equal(find(ui, "repo", "sales").host, "db.example.com")
        assert.equal(find(ui, "repo", "sales").port, 5433)
      })
    }
  }

  test("is used by the test of the connection", async () => {
    const ui = await open()
    await press(ui, "n")
    ui.terminal.type(url.replace("/sales", "/shop"))
    ui.press("ctrl+t")
    await tick(ui)
    assert.match(prose(ui), /The connection works/)
    assert.match(ui.screen(), /Host +db\.example\.com/)
  })

  test("keeps the name of a profile that is edited", async () => {
    const ui = await open()
    await press(ui, "e")
    fill(ui, { name: url })
    await press(ui, "tab")
    assert.match(ui.screen(), /› Name +shop-local/)
    await press(ui, "enter")
    await press(ui, "n")
    assert.equal(find(ui, "repo", "shop-local").host, "db.example.com")
  })

  test("with a mistake is explained, is not saved, and can be left", async () => {
    const ui = await open()
    await press(ui, "n")
    ui.terminal.type("postgres://ada@db:99999/sales")
    await press(ui, "tab")
    assert.match(prose(ui), /The port in the connection URL must be a whole number/)
    assert.match(ui.screen(), /› Host +localhost/)
    await press(ui, "enter")
    assert.match(ui.screen(), /› Name +postgres:\/\/ada@db:99999\/sales/)
    assert.match(prose(ui), /The port in the connection URL must be a whole number/)
    assert.equal(ui.app.state.dialogs.length, 1)
  })

  test("a name that is no URL is left as it is", async () => {
    const ui = await open()
    await press(ui, "n")
    ui.terminal.type("postgres")
    await press(ui, "tab")
    assert.match(ui.screen(), /› Host +localhost/)
    assert.match(ui.screen(), /Name +postgres/)
  })
})

describe("the test of the connection", () => {
  const ref = { scope: "repo", name: "shop-local" } as const

  test("says that it works and leaves nothing open nor saved", async () => {
    const ui = await open()
    const before = saved(ui)
    await press(ui, "n")
    assert.match(hints(ui), /Ctrl\+t test connection/)
    fill(ui, { host: "db", database: "shop", user: "ada" })
    ui.press("ctrl+t")
    await tick(ui)
    // It does not need a name.
    assert.match(prose(ui), /The connection works: PostgreSQL 18\.\d+, (not )?encrypted\./)
    const { opened } = ui.services.connections
    assert.equal(opened.length, 1)
    assert.equal(opened[0]?.target.host, "db")
    assert.equal(opened[0]?.closed, true)
    assert.equal(ui.app.state.profile, null)
    assert.deepEqual(saved(ui), before)
  })

  test("uses the password of the form, or says that one is needed", async () => {
    const ui = await open()
    ui.services.connections.password = secret
    await press(ui, "n")
    fill(ui, { host: "db", database: "shop", user: "ada" })
    ui.press("ctrl+t")
    await tick(ui)
    assert.match(prose(ui), /The server asks for a password\. Type it above to test it\./)
    fill(ui, { password: "wrong" })
    ui.press("ctrl+t")
    await tick(ui)
    assert.match(
      prose(ui),
      /The server refused this password: password authentication .*failed for user "ada"\./,
    )
    fill(ui, { password: secret })
    ui.press("ctrl+t")
    await tick(ui)
    assert.match(prose(ui), /The connection works/)
    assert.doesNotMatch(ui.screen(), /s3cr/)
    assert.equal(await ui.services.secrets.get(ref), null)
  })

  test("of a saved profile finds its password in the keychain", async () => {
    const ui = await open()
    ui.services.connections.password = secret
    await ui.services.secrets.set(ref, secret)
    await press(ui, "e")
    ui.press("ctrl+t")
    await tick(ui)
    assert.match(prose(ui), /The connection works/)
    // A copy is not the same profile.
    await press(ui, "escape", "y")
    ui.press("ctrl+t")
    await tick(ui)
    assert.match(prose(ui), /The server asks for a password/)
  })

  test("explains a failure, and Escape cancels one that waits", async () => {
    const ui = await open()
    const { connections } = ui.services
    connections.failNext(new ConnectionError("unreachable", "db:5432 did not answer."))
    await press(ui, "e")
    ui.press("ctrl+t")
    await tick(ui)
    assert.match(prose(ui), /db:5432 did not answer\./)
    connections.pause()
    ui.press("ctrl+t")
    await tick(ui)
    assert.match(ui.screen(), /│ Testing the connection… +│/)
    ui.press("escape")
    await tick(ui)
    assert.match(ui.screen(), /╭─ Edit shop-local ─/)
    assert.doesNotMatch(ui.screen(), /Testing/)
    connections.resume()
    await tick(ui)
    assert.equal(connections.opened.length, 0)
  })

  test("leaves the connection of the interface alone", async () => {
    const ui = await open()
    await press(ui, "enter")
    await press(ui, "j", "e")
    ui.press("ctrl+t")
    await tick(ui)
    assert.match(prose(ui), /The connection works/)
    assert.deepEqual(
      ui.services.connections.opened.map(({ closed }) => closed),
      [false, true],
    )
    assert.equal(ui.app.state.profile?.name, "shop-local")
  })
})

describe("an edit", () => {
  const ref = { scope: "repo", name: "shop-local" } as const

  test("changes only the profile, in its place", async () => {
    const ui = await open()
    await press(ui, "j", "e")
    assert.match(ui.screen(), /╭─ Edit shop-staging ─/)
    assert.match(ui.screen(), /Password +not changed/)
    fill(ui, { host: "10.0.0.7" })
    await press(ui, "enter")
    assert.deepEqual(saved(ui), ["repo/shop-local", "repo/shop-staging", "user/shop-prod"])
    assert.equal(find(ui, "repo", "shop-staging").host, "10.0.0.7")
    assert.deepEqual(ui.app.state.dialogs, [])
  })

  for (const [what, change, to] of [
    ["name", (ui: UiTest) => fill(ui, { name: "local" }), { scope: "repo", name: "local" }],
    [
      "scope",
      (ui: UiTest) => choose(ui, "scope", "your home"),
      { scope: "user", name: "shop-local" },
    ],
  ] as const) {
    test(`of the ${what} takes the password along, and leaves no copy`, async () => {
      const ui = await open()
      const { secrets } = ui.services
      await secrets.set(ref, secret)
      await press(ui, "e")
      change(ui)
      await press(ui, "enter")
      assert.equal(saved(ui).length, 3)
      assert.equal(find(ui, to.scope, to.name).host, "localhost")
      assert.equal(saved(ui).includes("repo/shop-local"), false)
      assert.equal(await secrets.get(to), secret)
      assert.equal(await secrets.get(ref), null)
      assert.equal(cursorOf(ui), to.name)
    })
  }

  test("comes back with what was typed when the file cannot be written", async () => {
    const ui = await open()
    await press(ui, "e")
    fill(ui, { host: "10.0.0.7", password: "typed" })
    // The name and the scope are the same, so the first call is the one that writes.
    ui.services.config.profiles.failNext(new Error("The disk is full"))
    await press(ui, "enter")
    assert.match(prose(ui), /The profile was not saved\. The disk is full\./)
    assert.match(ui.screen(), /Host +10\.0\.0\.7/)
    assert.match(ui.screen(), /Password +•{5}/)
    assert.equal(find(ui, "repo", "shop-local").host, "localhost")
    await press(ui, "enter")
    assert.equal(find(ui, "repo", "shop-local").host, "10.0.0.7")
  })

  test("to a name that is taken is refused, its own is not", async () => {
    const ui = await open()
    await press(ui, "e")
    fill(ui, { name: "shop-staging" })
    await press(ui, "enter")
    assert.match(ui.screen(), /This name is already used there\./)
    fill(ui, { name: "shop-local" })
    await press(ui, "enter")
    assert.deepEqual(ui.app.state.dialogs, [])
  })

  test("a keychain that refuses is reported, and the profile is saved", async () => {
    const ui = await open()
    ui.services.secrets.failNext(new Error("The keychain is locked"))
    await press(ui, "e")
    fill(ui, { name: "local" })
    await press(ui, "enter")
    assert.match(messages(ui).join(), /still under its previous name .* The keychain is locked\./)
    assert.equal(find(ui, "repo", "local").host, "localhost")
  })

  test("of the connected profile keeps the connection, and its target on the screen", async () => {
    const ui = await open({ columns: 160, rows: 50 })
    await press(ui, "enter")
    await press(ui, "e")
    fill(ui, { name: "local", host: "10.0.0.7" })
    choose(ui, "readOnly", "yes")
    await press(ui, "enter")
    assert.match(ui.screen(), /● local +RO repo/)
    assert.match(ui.screen(), /local {2}postgres@localhost:5432\/shop/)
    assert.doesNotMatch(ui.screen(), /READ-ONLY/)
    assert.equal(ui.services.connections.current?.target.host, "localhost")
    assert.deepEqual(messages(ui), ["local is saved. Connect again to use its new settings."])
  })

  test("waits for the end of a connection to the same profile, and so does a deletion", async () => {
    const ui = await open()
    ui.services.connections.pause()
    ui.press("enter")
    ui.press("e")
    ui.press("d", "d")
    await tick(ui)
    assert.deepEqual(ui.app.state.dialogs, [])
    assert.deepEqual(messages(ui), [
      "PostuiSQL is connecting to shop-local. Wait for it to end, or cancel it.",
    ])
    ui.services.connections.resume()
    await ui.settle()
    assert.equal(ui.app.state.profile?.name, "shop-local")
  })
})

describe("a duplicate", () => {
  test("starts from the values of the profile, under a name that is free", async () => {
    const ui = await open()
    await ui.services.secrets.set({ scope: "user", name: "shop-prod" }, secret)
    await press(ui, "G", "y")
    assert.match(ui.screen(), /╭─ Duplicate shop-prod ─/)
    assert.match(ui.screen(), /Password +asked when connecting/)
    await press(ui, "enter")
    const { name, ...copy } = find(ui, "user", "shop-prod-copy")
    const { name: original, ...values } = find(ui, "user", "shop-prod")
    assert.deepEqual(copy, values)
    assert.notEqual(name, original)
    assert.equal(cursorOf(ui), "shop-prod-copy")
    // The password belongs to the first one.
    assert.equal(await ui.services.secrets.get({ scope: "user", name }), null)
    await press(ui, "g", "g", "G", "k", "y")
    await press(ui, "enter")
    assert.ok(saved(ui).includes("user/shop-prod-copy-2"), saved(ui).join())
  })
})

describe("dd", () => {
  const ref = { scope: "repo", name: "shop-local" } as const

  test("asks, and Enter or Escape keeps the profile", async () => {
    for (const key of ["enter", "escape", "n"]) {
      const ui = await open()
      await press(ui, "d", "d")
      assert.match(prose(ui), /shop-local will be removed from the repository \(…\/shop\/\.post/)
      await press(ui, key)
      assert.equal(saved(ui).length, 3)
    }
  })

  test("deletes the profile, without a second question when it has no password", async () => {
    const ui = await open()
    await press(ui, "d", "d")
    await press(ui, "y")
    assert.deepEqual(saved(ui), ["repo/shop-staging", "user/shop-prod"])
    assert.deepEqual(ui.app.state.dialogs, [])
    assert.deepEqual(messages(ui), ["The profile shop-local is deleted."])
    assert.doesNotMatch(ui.screen(), /○ shop-local/)
  })

  for (const [key, left] of [
    ["y", null],
    ["enter", secret],
    ["escape", secret],
  ] as const) {
    test(`offers to delete the password too: ${key}`, async () => {
      const ui = await open()
      await ui.services.secrets.set(ref, secret)
      await press(ui, "d", "d")
      await press(ui, "y")
      assert.match(prose(ui), /The system keychain still has the password of shop-local\./)
      assert.equal(saved(ui).length, 2)
      await press(ui, key)
      assert.equal(await ui.services.secrets.get(ref), left)
      assert.deepEqual(ui.app.state.dialogs, [])
    })
  }

  test("a keychain that refuses is reported", async () => {
    const ui = await open()
    await press(ui, "d", "d")
    ui.services.secrets.failNext(new Error("The keychain is locked"))
    await press(ui, "y")
    assert.match(messages(ui).join(), /may still have the password .* The keychain is locked\./)
    assert.equal(saved(ui).length, 2)
  })

  test("a file that cannot be written keeps the profile, and says why", async () => {
    const ui = await open()
    await press(ui, "d", "d")
    ui.services.config.profiles.failNext(new Error("The disk is full"))
    await press(ui, "y")
    assert.deepEqual(messages(ui), ["The disk is full"])
    assert.match(ui.screen(), /○ shop-local/)
  })

  test("is refused on the connected profile", async () => {
    const ui = await open()
    await press(ui, "enter")
    await press(ui, "d", "d")
    assert.deepEqual(messages(ui), ["shop-local is connected. Disconnect before you delete it."])
    assert.equal(saved(ui).length, 3)
  })
})
