// What the screen says of several connections: their names in the borders, their marks in Profiles, and
// their number in the status line.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest, type UiTestOptions } from "../../../test/helpers/ui.ts"
import { createFakeServices, type FakeServices } from "../../core/fakes/index.ts"
import { defaultSettings, type Profile, profileWithName, serverTarget } from "../../core/index.ts"
import { focusPanel, openObject, showTab } from "../actions.ts"
import { confirm } from "../components/dialog.ts"
import { goToId } from "../components/list.ts"
import { openTable } from "../open-table.ts"
import type { App } from "../panel.ts"
import { loadProfiles } from "../profiles/saved.ts"
import { connectToServer } from "../session.ts"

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

/** Puts the cursor of Profiles on a row, with the focus. */
function goTo(ui: UiTest, row: string): void {
  const { state } = shownApp(ui)
  focusPanel(state, "profiles")
  goToId(state.profiles.list, row)
  ui.app.redraw()
  ui.terminal.settle()
}

async function on(ui: UiTest, row: string, key: string): Promise<void> {
  goTo(ui, row)
  await press(ui, key)
}

/** Opens each of these profiles, on the rows of its orders. The last one is on the screen. */
async function openRows(rows: readonly string[], options: UiTestOptions = {}): Promise<UiTest> {
  const ui = openUiTest(options)
  await ui.settle()
  for (const row of rows) {
    await on(ui, row, "o")
    openTable(shownApp(ui), { schema: "public", name: "orders" })
    await ui.settle()
  }
  return ui
}

const lines = (ui: UiTest) => ui.terminal.screen()
const status = (ui: UiTest) => lines(ui).at(-2) ?? ""

/** The line with that text, which must be there. */
function lineWith(ui: UiTest, text: string): string {
  return lines(ui).find((line) => line.includes(text)) ?? assert.fail(`${text}\n${ui.screen()}`)
}

/** Whether each of these texts is on the screen. */
function shows(ui: UiTest, ...texts: string[]): void {
  for (const text of texts) {
    assert.ok(ui.screen().includes(text), `${text}\n${ui.screen()}`)
  }
}

/** The sample, where the profile of the production has another name. */
function withProdNamed(name: string): FakeServices {
  const services = createFakeServices()
  services.config.profiles.items = services.config.profiles.items.map(
    (profile): Profile => (profile.name === "shop-prod" ? profileWithName(profile, name) : profile),
  )
  return services
}

describe("the names of the connections", () => {
  for (const [columns, rows] of sizes) {
    test(`are not there with one connection, before nor after, at ${columns}x${rows}`, async () => {
      const ui = await openRows([local], { columns, rows })
      goTo(ui, local)
      const before = ui.screen()
      shows(ui, " 5 SQL · orders ─", "─ row 1 of 64 · id bigint", "● shop-local ")
      assert.match(before, /─ 2 Schema ─/)
      assert.match(before, /─ 3 Changes ─/)
      assert.match(status(ui), / NORMAL {2}shop-local › public\.orders/)

      await on(ui, staging, "o")
      assert.notEqual(ui.screen(), before)
      await on(ui, staging, "x")
      goTo(ui, local)
      ui.advance(60_000)
      ui.advance(60_000)
      assert.equal(ui.screen(), before)
    })
  }

  test("are in the borders and in the status line, at 80x24", async () => {
    const ui = await openRows([local, prod])
    shows(
      ui,
      "╭─ 5 SQL · shop-prod RO · orders ─",
      "╭─ 2 Schema · shop-p… RO ╮",
      "╭─ 3 Changes · shop-… RO ╮",
      "╭─ 4 Queries & reports ──╮",
      "─ shop-prod RO · row 1 of 64 · id bigint · 0 ms ─╯",
      "  NORMAL  shop-prod 2/2 › public.orders   READ-ONLY",
    )
    await press(ui, "g", "s")
    focusPanel(shownApp(ui).state, "results")
    await press(ui, "d", "d")
    goTo(ui, local)
    shows(
      ui,
      "╭─ 1 Profiles ───────────╮╭─ 5 SQL · shop-local · orders ─",
      "│ ● shop-local    ~ repo │",
      "│ ○ shop-staging    repo │",
      "│ ◐ shop-prod    RO user │",
      "╰──── 1 of 2 · 1 queued ─╯",
      "╭─ 2 Schema · shop-local ╮",
      "╭─ 3 Changes (1) · shop… ╮",
      "  NORMAL  shop-local 1/2 › public.orders  1 queued",
    )
    goTo(ui, staging)
    // A profile that is closed has nothing to say.
    shows(ui, "╰────────────────────────╯")
  })

  test("are in the borders and in the status line, at 160x50", async () => {
    const ui = await openRows([local, prod], { columns: 160, rows: 50 })
    shows(
      ui,
      "╭─ 5 SQL · shop-prod RO · orders ─",
      "│ ◐ shop-local              repo │",
      "│ ● shop-prod            RO user │",
      "╰─────────────────────── 2 of 2 ─╯",
      "╭─ 2 Schema · shop-prod RO ──────╮",
      "╭─ 3 Changes · shop-prod RO ─────╮",
      "─ shop-prod RO · row 1 of 64 · id bigint · 0 ms ─╯",
      "  NORMAL  shop-prod 2/2 › public.orders   READ-ONLY   postgres@db.example.com:5432/shop",
    )
  })

  for (const [columns, rows] of [[60, 16], ...sizes] as const) {
    test(`are cut when they are long, and RO never is, at ${columns}x${rows}`, async () => {
      const name = `production-of-the-shop-${"in-the-north-".repeat(12)}end`
      const ui = await openRows([local, prod.replace("shop-prod", name)], {
        columns,
        rows,
        services: withProdNamed(name),
      })
      const check = () => {
        for (const title of [" 5 SQL · ", " 2 Schema · ", " 3 Changes"]) {
          assert.match(lineWith(ui, title), new RegExp(`${title}.*produc?.*… RO [─·╮]`))
        }
        assert.match(lines(ui).at(-3) ?? "", /─ product.*… RO · row 1 of/)
        assert.match(status(ui), /product.*… 2\/2 .* READ-ONLY/)
        for (const line of lines(ui).slice(0, -2)) {
          assert.match(line, /[╮╯│]$/, line)
        }
      }
      check()
      assert.match(lineWith(ui, " 5 SQL"), /… RO · orders /)
      // With several buffers, the one that is open stays in the strip.
      openObject(shownApp(ui).state, { kind: "query", title: "scratch" }, "select 1")
      ui.app.redraw()
      await ui.settle()
      assert.match(lineWith(ui, " 5 SQL"), / 5 SQL · p.*… RO .* scratch /)
      assert.match(lines(ui).at(-3) ?? "", /─ product.*… RO ─╯$/)
    })
  }

  test("leave the titles of a report and of the other tabs", async () => {
    const ui = await openRows([local, prod])
    for (const tab of ["structure", "explain", "relations"] as const) {
      showTab(shownApp(ui).state, tab)
      ui.app.redraw()
      await ui.settle()
      assert.match(lines(ui).at(-3) ?? "", /─ shop-prod RO (· .*)?─╯$/, tab)
    }
  })

  test("do not move what a click finds in the strip of the buffers", async () => {
    const ui = await openRows([local, prod])
    const { state } = shownApp(ui)
    openObject(state, { kind: "query", title: "scratch" }, "select 1")
    ui.app.redraw()
    ui.terminal.settle()
    for (const title of ["orders", "scratch"]) {
      const at = lineWith(ui, " 5 SQL").indexOf(` ${title} `) + 1
      ui.terminal.click(at, 0)
      await ui.settle()
      const { open } = state
      assert.equal(
        open?.kind === "table" ? open.relation.name : open?.kind,
        title.replace("scratch", "query"),
      )
    }
  })
})

describe("the marks of Profiles", () => {
  for (const [columns, rows] of sizes) {
    test(`tell the first thing that is true, in words too, at ${columns}x${rows}`, async () => {
      const ui = await openRows([local, staging], { columns, rows })
      const behind = shownApp(ui)
      const connection = ui.services.connections.opened[1] ?? assert.fail("Not connected.")
      const check = (row: RegExp, words: string) => {
        goTo(ui, staging)
        assert.match(ui.screen(), row)
        const place = columns === 80 && words.length > 11 ? "" : "2 of 2 · "
        shows(ui, `─ ${place}${words} ─╯`)
      }
      await press(ui, "g", "s")
      goTo(ui, staging)
      assert.match(ui.screen(), /│ ◐ shop-staging {4,}repo │/)
      shows(ui, "─ 2 of 2 ─╯")

      // The last one of the table first: each one is then before those that are already true.
      behind.workspaces.show(behind.id)
      focusPanel(behind.state, "results")
      await press(ui, "d", "d", "g", "s")
      check(/│ ◐ shop-staging +~ repo │/, "1 queued")
      connection.transactionState = "in-transaction"
      check(/│ ◐ shop-staging +T repo │/, "transaction open")
      behind.state.run.running = true
      check(/│ ◐ shop-staging +… repo │/, "running")
      const answer = confirm(behind, { title: "Overwrite the file?", message: "It exists." })
      check(/│ ◐ shop-staging +\? repo │/, "waits for an answer")

      // Once on the screen, the question is there to be read, and the row tells the rest.
      behind.workspaces.show(behind.id)
      ui.terminal.settle()
      assert.match(ui.screen(), /Overwrite the file/)
      assert.equal(behind.state.connections.items[1]?.mark, "running")
      ui.press("escape")
      assert.equal(await answer, false)
      behind.state.run.running = false
      connection.transactionState = "idle"
      goTo(ui, staging)
      assert.match(ui.screen(), /│ ● shop-staging +~ repo │/)
    })
  }

  test("a profile that connects beside is open, and runs", async () => {
    const ui = await openRows([local])
    ui.services.connections.pause()
    goTo(ui, staging)
    ui.press("o")
    await new Promise<void>((resolve) => setImmediate(resolve))
    ui.terminal.settle()
    goTo(ui, staging)
    shows(ui, "│ ◐ shop-local      repo │", "│ ● shop-staging  … repo │", " 5 SQL · shop-staging ")
    assert.match(status(ui), /not connected 2\/2/)
    ui.press("g", "s")
    ui.terminal.settle()
    shows(ui, "│ ● shop-local      repo │", "│ ◐ shop-staging  … repo │")
    ui.services.connections.resume()
    await ui.settle()
    shows(ui, "│ ● shop-local      repo │", "│ ◐ shop-staging    repo │")
  })

  for (const [columns, rows] of sizes) {
    test(`the three kinds of row differ in ASCII and without colours, at ${columns}x${rows}`, async () => {
      const services = createFakeServices()
      services.config.loadedSettings = {
        value: { ...defaultSettings, ui: { ...defaultSettings.ui, glyphs: "ascii" } },
        problems: [],
      }
      for (const given of [createFakeServices(), services]) {
        const isAscii = given === services
        const ui = await openRows([local, prod], { columns, rows, colors: "none", services: given })
        const rowOf = (name: string) =>
          lines(ui)
            .find((line) => line.startsWith(`${name} `, 4))
            ?.slice(2, 4 + name.length)
        const [here, behind, closed] = isAscii ? ["*", "@", "o"] : ["●", "◐", "○"]
        goTo(ui, staging)
        assert.equal(rowOf("shop-prod"), `${here} shop-prod`)
        assert.equal(rowOf("shop-local"), `${behind} shop-local`)
        assert.equal(rowOf("shop-staging"), `${closed} shop-staging`)

        // What runs is not taken for what is queued.
        await press(ui, "g", "s")
        focusPanel(shownApp(ui).state, "results")
        await press(ui, "d", "d")
        const other = ui.services.connections.opened[1]
        other?.pause()
        ui.app.everyWorkspace(({ state, id }) => {
          state.run.running = id !== shownApp(ui).id
        })
        ui.app.redraw()
        ui.terminal.settle()
        assert.match(lineWith(ui, " shop-local  "), / ~ repo /)
        assert.match(lineWith(ui, " shop-prod  "), isAscii ? / > RO user / : / … RO user /)
        other?.resume()
      }
    })
  }
})

describe("a connection from a URL", () => {
  const target = serverTarget(
    {
      host: "db.internal",
      port: 5433,
      database: "shop",
      user: "ada",
      sslMode: "prefer",
      sslRootCert: null,
      readOnly: true,
    },
    null,
    false,
    null,
    null,
  )

  async function openUrl(columns = 80, rows = 24): Promise<UiTest> {
    const ui = openUiTest({ columns, rows })
    await ui.settle()
    ui.app.run(() => connectToServer(ui.app, { target, password: null, options: {}, warnings: [] }))
    await ui.settle()
    return ui
  }

  const rowsOf = ({ app }: UiTest) => app.state.profiles.list.items.map(({ id }) => id)

  for (const [columns, rows] of sizes) {
    test(`has the last row while several are open, at ${columns}x${rows}`, async () => {
      const ui = await openUrl(columns, rows)
      assert.deepEqual(rowsOf(ui), [local, staging, prod])
      await on(ui, local, "o")
      assert.deepEqual(rowsOf(ui), [local, staging, prod, "temporary"])
      goTo(ui, "temporary")
      assert.match(ui.screen(), /│ ◐ db\.internal(\/shop|…) +RO temp │/)
      shows(ui, "─ 1 of 2 ─╯")

      await press(ui, "enter")
      assert.match(ui.screen(), /│ ● db\.internal(\/shop|…) +RO temp │/)
      assert.match(status(ui), /db\.internal\/shop 1\/2/)
      await on(ui, local, "x")
      // Alone again, it has no row, as before.
      assert.deepEqual(rowsOf(ui), [local, staging, prod])
      assert.match(status(ui), /db\.internal\/shop /)
      assert.equal(ui.services.connections.opened[0]?.closed, false)
    })
  }

  test("can be closed from another one, and its row goes with it", async () => {
    const ui = await openUrl()
    for (const row of [local, staging]) {
      await on(ui, row, "o")
    }
    await on(ui, "temporary", "x")
    assert.deepEqual(rowsOf(ui), [local, staging, prod])
    assert.equal(ui.services.connections.opened[0]?.closed, true)
    assert.match(status(ui), /shop-staging 2\/2/)
  })

  test("is not changed as a profile is, and can be saved as one", async () => {
    const ui = await openUrl()
    await on(ui, local, "o")
    for (const keys of [["e"], ["d", "d"]]) {
      goTo(ui, "temporary")
      await press(ui, ...keys)
      assert.equal(
        shownApp(ui).state.notifications.at(-1)?.message,
        "db.internal/shop is not a saved profile. Duplicate it to save it as one.",
      )
    }
    await on(ui, "temporary", "y")
    shows(ui, "Save db.internal/shop", "db.internal", "ada")
  })

  test("keeps its row when the profiles are read again, and follows its database", async () => {
    const ui = await openUrl()
    await on(ui, local, "o")
    await on(ui, "temporary", "enter")
    ui.press(":")
    ui.terminal.type("db postgres")
    await press(ui, "enter")
    assert.equal(ui.app.state.profiles.list.items.at(-1)?.label, "db.internal/postgres")
    assert.equal(ui.app.state.profiles.temporary?.server.target.database, "postgres")
    await loadProfiles(ui.app)
    assert.deepEqual(rowsOf(ui), [local, staging, prod, "temporary"])
  })
})
