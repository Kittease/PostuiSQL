import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { parseSnippetHeader } from "../../config/snippet-header.ts"
import { computedField, createFakeServices } from "../../core/fakes/index.ts"
import { type AdminQuery, PgError, type Profile } from "../../core/index.ts"
import { defaultEngine, engines, engineWithId } from "../../engines/index.ts"
import { namedParameters } from "../../sql/parameters.ts"
import { splitStatements } from "../../sql/statements.ts"
import { focusPanel, openObject } from "../actions.ts"
import { bufferTitles } from "../buffers/titles.ts"
import { openTable } from "../open-table.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/admin/admin.test.ts
const asText = { serializers: [(value: string) => value] }

const { sizes, roles, grants } = defaultEngine().admin

const sizeFields = ["schema", "name", "total_mb", "data_bytes", "index_bytes", "total_bytes"]
const grantFields = ["grantee", "kind", "schema", "name", "column", "privilege", "grantable"]

interface Options {
  readonly columns?: number
  readonly rows?: number
  /** Which profile of the sample to connect to, or null for none. The third is read-only. */
  readonly profile?: number | null
  /** The engine of every profile: PostgreSQL unless given. */
  readonly engine?: string
}

function withEngine(profile: Profile, engine: string): Profile {
  const { scope, name, host, port, database, user, sslMode, sslRootCert, readOnly } = profile
  return { scope, name, host, port, database, user, sslMode, sslRootCert, readOnly, engine }
}

/** The app on a server that answers the admin queries of PostgreSQL. */
async function open(options: Options = {}): Promise<UiTest> {
  const { columns = 80, rows = 24, profile = 0, engine } = options
  const services = createFakeServices()
  const { profiles } = services.config
  if (engine !== undefined) {
    profiles.items = profiles.items.map((item) => withEngine(item, engine))
  }
  const respond = (
    { sql }: AdminQuery,
    fields: readonly string[],
    ...answer: readonly (readonly string[])[]
  ) =>
    services.shop.respond(sql ?? "", {
      fields: fields.map((name) => computedField(name, /_(mb|bytes)$/.test(name) ? 1700 : 25)),
      rows: answer,
    })
  respond(
    sizes.tables,
    sizeFields,
    ["audit", "events", "118.4", "79192064", "44957696", "124149760"],
    ["public", "order_items", "5.2", "3448832", "2002944", "5451776"],
  )
  respond(
    sizes.indexes,
    ["schema", "name", "table", "total_mb", "total_bytes"],
    ["audit", "events_pkey", "events", "21.4", "22487040"],
  )
  respond(
    sizes.databases,
    ["name", "total_mb", "total_bytes"],
    ["shop", "136.0", "142606336"],
    ["postgres", "7.5", "7864320"],
  )
  respond(roles, ["name", "can_login"], ["ada", "t"], ["reporting", "f"])
  respond(grants, grantFields, ["reporting", "column", "public", "orders", "total", "SELECT", "f"])
  const ui = openUiTest({ columns, rows, services })
  await ui.settle()
  if (profile !== null) {
    ui.press("g", "g", ...Array<string>(profile).fill("j"), "enter")
    await ui.settle()
  }
  return ui
}

/** Types a command and runs it, without waiting for what it starts. */
function send(ui: UiTest, line: string): void {
  ui.press(":")
  ui.terminal.type(line)
  ui.press("enter")
}

async function command(ui: UiTest, line: string): Promise<void> {
  send(ui, line)
  await ui.settle()
}

const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
const sent = (ui: UiTest) => ui.services.connections.current?.statements ?? []
const textOf = (ui: UiTest) => ui.app.state.editor.vim.buffer.text
/** The columns of the rows on the screen. */
const shownColumns = (ui: UiTest) => ui.app.state.run.results.at(-1)?.fields.map(({ name }) => name)

/** What a refusal must leave as it was. */
function kept({ app, services }: UiTest) {
  const { state } = app
  return {
    titles: bufferTitles(state),
    active: state.buffers.active,
    text: state.editor.vim.buffer.text,
    focus: state.focus,
    tab: state.tab,
    queue: state.queue.changes.length,
    sent: services.connections.current?.statements.length,
  }
}

const screens = [
  [80, 24],
  [160, 50],
] as const

for (const [columns, rows] of screens) {
  for (const [line, name, query, row] of [
    ["sizes", "sizes", sizes.tables, /audit +events +118\.4/],
    ["sizes tables", "sizes", sizes.tables, /audit +events +118\.4/],
    ["sizes indexes", "sizes", sizes.indexes, /audit +events_pkey +events/],
    ["sizes databases", "sizes", sizes.databases, /shop +136\.0/],
    ["roles", "roles", roles, /reporting +/],
    ["grants", "grants", grants, /reporting +column +public +orders/],
  ] as const) {
    test(`:${line} opens a buffer, runs and shows its rows, at ${columns}x${rows}`, async () => {
      const ui = await open({ columns, rows })
      ui.app.run(async () => openTable(ui.app, { schema: "public", name: "customers" }))
      await ui.settle()
      await command(ui, line)
      const { state } = ui.app
      assert.deepEqual(bufferTitles(state), ["customers", name])
      assert.deepEqual(state.open, { kind: "query", title: name })
      assert.equal(textOf(ui), `${query.sql};`)
      assert.equal(state.focus, "results")
      assert.equal(state.tab, "results")
      assert.match(ui.screen(), new RegExp(`5 SQL .*${name}`))
      assert.match(ui.screen(), row)
      // The rows say that it worked.
      assert.deepEqual(messages(ui), [])
      // The rows have the keys.
      const before = state.grid?.column
      ui.press("l")
      assert.equal(state.grid?.column, (before ?? 0) + 1)
    })
  }

  test(`the rows of :sizes, then their chart, at${columns}x${rows}`, async (t) => {
    const ui = await open({ columns, rows })
    await command(ui, "sizes")
    t.assert.snapshot(ui.screen(), asText)
    while (ui.app.state.tab !== "chart") {
      ui.press("]")
    }
    await ui.settle()
    t.assert.snapshot(ui.screen(), asText)
    assert.match(ui.screen(), /█/)
    assert.match(ui.screen(), /events/)
  })

  test(`an engine without roles says why, and sends nothing, at ${columns}x${rows}`, async () => {
    const ui = await open({ columns, rows, engine: "sqlite" })
    const { missing } = engineWithId("sqlite").admin.roles
    for (const name of ["roles", "grants"]) {
      const before = kept(ui)
      await command(ui, name)
      assert.deepEqual(kept(ui), before)
      assert.deepEqual(messages(ui), [missing])
      // Wrapped or not, the whole sentence can be read.
      const prose = ui.screen().replace(/[│─╭╮╰╯\s]+/g, " ")
      assert.ok(prose.includes(missing), prose)
      ui.press("escape")
      ui.app.state.notifications = []
      await command(ui, "help")
      ui.press("/")
      ui.terminal.type(`:${name}`)
      ui.press("enter")
      assert.match(ui.screen(), new RegExp(`:${name} +SQLite has no roles: `))
      ui.press("escape", "escape")
    }
  })
}

describe("refused with a message, and nothing changes:", () => {
  /** The app with a table, a changed text and a change that waits. */
  async function busyUser(): Promise<UiTest> {
    const ui = await open()
    ui.app.run(async () => openTable(ui.app, { schema: "public", name: "customers" }))
    await ui.settle()
    ui.press("d", "d")
    await ui.settle()
    ui.update((state) => {
      openObject(state, { kind: "query", title: "scratch" }, "select * from orders")
      focusPanel(state, "sql")
    })
    assert.equal(ui.app.state.queue.changes.length, 1)
    return ui
  }

  for (const name of ["sizes", "roles", "grants"]) {
    test(`:${name} without a connection`, async () => {
      const ui = await open({ profile: null })
      const before = kept(ui)
      await command(ui, name)
      assert.deepEqual(kept(ui), before)
      assert.deepEqual(messages(ui), [
        `Not connected. Press Enter on a profile, then type :${name} again.`,
      ])
    })

    test(`:${name} while a statement runs`, async () => {
      const ui = await busyUser()
      ui.services.data.pause()
      ui.press("enter")
      assert.equal(ui.app.state.run.running, true)
      const before = kept(ui)
      send(ui, name)
      assert.deepEqual(kept(ui), before)
      assert.deepEqual(messages(ui), [
        "A statement is still running. Cancel it first, or wait for it to end.",
      ])
      ui.services.data.resume()
      await ui.settle()
      assert.deepEqual(bufferTitles(ui.app.state), ["customers", "scratch"])
    })
  }

  for (const word of ["views", "tables indexes", "constructor"]) {
    test(`:sizes ${word}`, async () => {
      const ui = await busyUser()
      const before = kept(ui)
      await command(ui, `sizes ${word}`)
      assert.deepEqual(kept(ui), before)
      assert.deepEqual(messages(ui), [
        `:sizes does not know "${word}". Type :sizes tables, :sizes indexes or :sizes databases.`,
      ])
    })
  }

  test("a word after :roles", async () => {
    const ui = await busyUser()
    const before = kept(ui)
    await command(ui, "roles ada")
    assert.deepEqual(kept(ui), before)
    assert.deepEqual(messages(ui), [":roles takes nothing after it. Type :roles alone."])
  })
})

test("the queue and the other buffers stay when it works, and again opens another buffer", async () => {
  const ui = await open()
  ui.app.run(async () => openTable(ui.app, { schema: "public", name: "customers" }))
  await ui.settle()
  ui.press("d", "d")
  await ui.settle()
  const { changes } = ui.app.state.queue
  const text = textOf(ui)
  await command(ui, "roles")
  await command(ui, "roles")
  assert.deepEqual(bufferTitles(ui.app.state), ["customers", "roles", "roles 2"])
  assert.equal(ui.app.state.queue.changes.length, 1)
  assert.equal(ui.app.state.queue.changes[0]?.id, changes[0]?.id)
  ui.press("g", "T", "g", "T")
  assert.equal(textOf(ui), text)
  assert.match(ui.screen(), /customers/)
})

test("they run on a read-only profile, and R reads again", async () => {
  const ui = await open({ profile: 2 })
  assert.equal(ui.app.state.profile?.readOnly, true)
  for (const line of ["sizes", "sizes indexes", "sizes databases", "roles", "grants"]) {
    await command(ui, line)
    assert.deepEqual(messages(ui), [], line)
    assert.ok(shownColumns(ui)?.includes("name"), line)
    const before = sent(ui).length
    ui.press("R")
    await ui.settle()
    assert.ok(sent(ui).length > before, line)
  }
})

test("a failure of the server is shown as that of any statement", async () => {
  const ui = await open()
  ui.services.shop.failOn(
    "pg_roles",
    new PgError({ severity: "ERROR", code: "42501", message: "permission denied for pg_roles" }),
  )
  await command(ui, "roles")
  assert.deepEqual(messages(ui), ["permission denied for pg_roles"])
  assert.deepEqual(ui.app.state.open, { kind: "query", title: "roles" })
})

test("a report that is open is closed, and its place shows the rows", async () => {
  const ui = await open()
  await command(ui, "report sales-dashboard")
  assert.ok(ui.app.state.report.opened !== null)
  await command(ui, "roles")
  assert.equal(ui.app.state.report.opened, null)
  assert.match(ui.screen(), /reporting/)
  assert.equal(ui.app.state.focus, "results")
})

describe("each query is one statement that only reads and asks for nothing:", () => {
  for (const { name, admin, dialect } of engines) {
    test(name, () => {
      const { tables, indexes, databases } = admin.sizes
      for (const query of [tables, indexes, databases, admin.roles, admin.grants]) {
        if (query.sql !== null) {
          const text = `${query.sql};`
          const statements = splitStatements(text, dialect)
          assert.equal(statements.length, 1, text)
          assert.equal(statements[0]?.writes, false, text)
          assert.deepEqual(namedParameters(query.sql, dialect), [], text)
        }
      }
      for (const { sql } of [tables, indexes, databases]) {
        const { metadata, problems } = parseSnippetHeader(`${sql};`)
        assert.deepEqual(problems, [])
        assert.equal(metadata.chart?.type, "hbar-stacked")
      }
    })
  }
})
