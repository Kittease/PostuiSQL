import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../test/helpers/ui.ts"
import { createFakeServices, type FakeServices } from "../core/fakes/index.ts"
import { openObject } from "./actions.ts"
import { currentItem } from "./components/list.ts"
import type { LastSession } from "./last-session.state.ts"
import { lastSessionPath, parseLastSession } from "./last-session.ts"

const repository = "/work/shop/.postuisql"
const orders = { schema: "public", name: "orders" }
const staging: LastSession = {
  profile: { scope: "repo", name: "shop-staging" },
  repository,
  table: orders,
}

const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
const selected = (ui: UiTest) => currentItem(ui.app.state.profiles.list)?.id
const sqlOf = (ui: UiTest) => ui.app.state.editor.vim.buffer.lines.join("\n")

/** What is in the file, or null when it was not written. */
function saved(services: FakeServices): unknown {
  const text = services.files.contents.get(lastSessionPath(services))
  return text === undefined ? null : JSON.parse(text)
}

/** Opens the app after an earlier session. `content` is that of the file. */
async function openAfter(content: LastSession | string, services = createFakeServices()) {
  const text = typeof content === "string" ? content : JSON.stringify(content)
  services.files.contents.set(lastSessionPath(services), text)
  const ui = openUiTest({ services })
  await ui.settle()
  return ui
}

async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await ui.settle()
}

describe("without an argument", () => {
  for (const [columns, rows] of [
    [80, 24],
    [160, 50],
  ] as const) {
    test(`the cursor is on the last profile, not connected, at ${columns}x${rows}`, async () => {
      const services = createFakeServices()
      services.files.contents.set(lastSessionPath(services), JSON.stringify(staging))
      const ui = openUiTest({ columns, rows, services })
      await ui.settle()
      assert.equal(ui.app.state.focus, "profiles")
      assert.equal(selected(ui), "repo/shop-staging")
      assert.match(ui.screen(), /not connected/)
      assert.deepEqual(services.connections.opened, [])
      await press(ui, "enter")
      assert.match(ui.screen(), /● shop-staging/)
    })
  }

  test("the cursor is on the first profile when the last one is gone", async () => {
    const ui = await openAfter({
      profile: { scope: "repo", name: "gone" },
      repository,
      table: null,
    })
    assert.equal(selected(ui), "repo/shop-local")
    assert.deepEqual(messages(ui), [])
  })

  test("a profile of the same name in another repository is another profile", async () => {
    const ui = await openAfter({ ...staging, repository: "/work/other/.postuisql" })
    assert.equal(selected(ui), "repo/shop-local")
    await press(ui, "j", "enter")
    assert.equal(ui.app.state.profile?.name, "shop-staging")
    assert.equal(ui.app.state.open, null)
  })
})

describe("a file that cannot be used", () => {
  const damaged = [
    "",
    "{",
    "null",
    "[]",
    "42",
    "{}",
    '{"profile":"shop-local"}',
    '{"profile":{"scope":"team","name":"shop-local"}}',
    '{"profile":{"scope":"repo","name":1}}',
  ]
  for (const content of damaged) {
    test(`opens as the first time: ${JSON.stringify(content)}`, async () => {
      const ui = await openAfter(content)
      assert.equal(selected(ui), "repo/shop-local")
      assert.deepEqual(messages(ui), [])
      await press(ui, "enter")
      assert.deepEqual(saved(ui.services), {
        profile: { scope: "repo", name: "shop-local" },
        repository,
        table: null,
      })
    })
  }

  test("a damaged table does not lose the profile", () => {
    for (const table of ['"orders"', "[]", '{"schema":"public"}', '{"schema":1,"name":"a"}']) {
      const text = `{"profile":{"scope":"user","name":"shop-prod"},"table":${table}}`
      assert.deepEqual(parseLastSession(text), {
        profile: { scope: "user", name: "shop-prod" },
        repository: null,
        table: null,
      })
    }
  })

  test("one that cannot be read opens as the first time", async () => {
    const services = createFakeServices()
    services.files.failNext(new Error("Could not read session.json: it is not UTF-8 text."))
    const ui = await openAfter(staging, services)
    assert.equal(selected(ui), "repo/shop-local")
    assert.deepEqual(messages(ui), [])
  })

  test("one that cannot be written is said once, and the connection stays", async () => {
    const ui = openUiTest()
    await ui.settle()
    ui.services.files.failNext(new Error("Could not save session.json: the disk is full"))
    ui.services.files.failNext(new Error("Could not save session.json: the disk is full"))
    await press(ui, "enter")
    await press(ui, "j", "enter")
    assert.deepEqual(messages(ui), [
      "PostuiSQL will not remember this session. Could not save session.json: the disk is full",
    ])
    assert.equal(ui.app.state.profile?.name, "shop-staging")
  })
})

describe("what is remembered", () => {
  test("is the profile as soon as it is connected, then the table when leaving", async () => {
    const ui = openUiTest()
    await ui.settle()
    assert.equal(saved(ui.services), null)
    await press(ui, "G", "enter")
    const profile = { scope: "user", name: "shop-prod" }
    assert.deepEqual(saved(ui.services), { profile, repository: null, table: null })
    ui.update((state) => openObject(state, { kind: "table", relation: orders }))
    ui.app.detach()
    await ui.app.idle()
    assert.deepEqual(saved(ui.services), { profile, repository: null, table: orders })
  })

  test("is the profile that was left, after a disconnection", async () => {
    const ui = openUiTest()
    await ui.settle()
    await press(ui, "enter")
    ui.update((state) => openObject(state, { kind: "table", relation: orders }))
    await press(ui, "x")
    ui.app.detach()
    await ui.app.idle()
    assert.deepEqual(saved(ui.services), {
      profile: { scope: "repo", name: "shop-local" },
      repository,
      table: orders,
    })
  })

  test("is not a profile that could not be connected to", async () => {
    const ui = await openAfter(staging)
    ui.services.connections.failNext(new Error("The host was not found."))
    await press(ui, "k", "enter")
    await press(ui, "escape")
    assert.deepEqual(saved(ui.services), staging)
  })
})

describe("the table that was open", () => {
  test("is opened again with its profile and its rows, without moving the focus", async () => {
    const ui = await openAfter(staging)
    await press(ui, "enter")
    assert.deepEqual(ui.app.state.open, { kind: "table", relation: orders })
    assert.match(sqlOf(ui), /^SELECT \* FROM .*orders.*;$/)
    assert.match(ui.screen(), /shop-staging › public\.orders/)
    assert.equal(ui.app.state.focus, "profiles")
    assert.match(ui.screen(), /◻ +1064 /)
  })

  test("is not opened with another profile", async () => {
    const ui = await openAfter(staging)
    await press(ui, "k", "enter")
    assert.equal(ui.app.state.profile?.name, "shop-local")
    assert.equal(ui.app.state.open, null)
  })

  test("is forgotten when it no longer exists", async () => {
    const ui = await openAfter({ ...staging, table: { schema: "public", name: "dropped" } })
    await press(ui, "enter")
    assert.equal(ui.app.state.open, null)
    assert.equal(sqlOf(ui), "")
    assert.deepEqual(messages(ui), [])
    ui.app.detach()
    await ui.app.idle()
    assert.deepEqual(saved(ui.services), { ...staging, table: null })
  })

  test("does not replace what was typed before it is there", async () => {
    const ui = await openAfter(staging)
    await press(ui, "g", "5", "i")
    ui.terminal.type("SELECT 1")
    await press(ui, "escape", "g", "1", "enter")
    assert.equal(ui.app.state.profile?.name, "shop-staging")
    assert.equal(sqlOf(ui), "SELECT 1")
    assert.equal(ui.app.state.open, null)
  })

  test("is kept when the interface closes before it is there", async () => {
    const ui = await openAfter(staging)
    ui.services.catalog.pause()
    ui.press("enter")
    while (ui.app.state.lastSession.reopening === null) {
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    ui.app.detach()
    ui.services.catalog.resume()
    await ui.app.idle()
    assert.deepEqual(saved(ui.services), staging)
  })
})
