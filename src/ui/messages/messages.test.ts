import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, shownTheme, type UiTest } from "../../../test/helpers/ui.ts"
import { createFakeServices } from "../../core/fakes/index.ts"
import { ConnectionError, PgError, themeNames } from "../../core/index.ts"
import { Secret } from "../../pg/secret.ts"
import { notify } from "../actions.ts"
import { connectToServer } from "../session.ts"
import { contrast, messageColor, themes } from "../theme.ts"
import { MessageLog, mostMessages } from "./log.ts"

process.env.TZ = "UTC"

// Update the snapshots with: node --test --test-update-snapshots src/ui/messages/messages.test.ts
const asText = { serializers: [(value: string) => value] }

const readOnly = "This profile is read-only. Connect with another one to edit."
const saved =
  "top-customers.sql is saved in the repository (…/shop/.postuisql). Commit it to share it with your team."

/** Types a command and runs it. */
function command(ui: UiTest, text: string): void {
  ui.press(":")
  ui.terminal.type(text)
  ui.press("enter")
}

/** The list as one line, without the borders, to find a sentence that was wrapped. */
const prose = (ui: UiTest) => ui.screen().replace(/[│╭╮╰╯─\s]+/g, " ")

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`:messages shows the last messages in full at ${columns}x${rows}`, async (t) => {
    const ui = openUiTest({ columns, rows })
    await ui.settle()
    ui.press("G", "enter")
    await ui.settle()
    ui.update((state) => notify(state, readOnly, "warning"))
    ui.advance(65_000)
    ui.update((state) => notify(state, saved, "success"))
    ui.update((state) => notify(state, "syntax error at or near\n\t\u001b[31mSELEC", "error"))
    ui.advance(3_600_000)
    ui.press("escape")
    ui.advance(3_600_000)
    const before = ui.screen()
    command(ui, "messages")
    t.assert.snapshot(ui.screen(), asText)
    for (const message of [readOnly, saved]) {
      assert.ok(prose(ui).includes(message), message)
    }
    for (const [text, color] of [
      ["top-customers", shownTheme.success],
      ["syntax", shownTheme.error],
      ["This profile", shownTheme.warning],
    ] as const) {
      const at = ui.terminal.find(text)
      assert.ok(at, text)
      assert.equal(ui.terminal.cell(at.x, at.y).fg, color, text)
    }
    ui.press("escape")
    assert.equal(ui.screen(), before)
    ui.press("g", "<")
    assert.match(ui.screen(), /─ Messages ─/)
    ui.press("q")
    assert.equal(ui.screen(), before)
    assert.equal(ui.stops(), 0)
  })
}

const long = "is said in a sentence that does not fit in the status line, whatever the theme is."

for (const name of themeNames) {
  test(`messages can be read in ${name}, in the status line, above it and in the list`, () => {
    const theme = themes[name]
    for (const level of ["info", "success", "warning", "error"] as const) {
      const ui = openUiTest({ theme: name })
      const look = (text: string) => {
        const { x, y } = ui.terminal.find(text) ?? assert.fail(`${text} is not on the screen`)
        const { fg = "default", bg = "default" } = ui.terminal.cell(x, y)
        const found = contrast(fg, bg)
        assert.ok(found === null || found >= 3, `${level}: ${text} is ${found?.toFixed(2)}`)
        return { fg, bg }
      }
      ui.update((state) => notify(state, `A short ${level}.`, level))
      const color = level === "info" ? theme.muted : messageColor(theme, level, theme.background)
      assert.deepEqual(look("A short"), { fg: color, bg: theme.background })
      ui.press("escape")
      ui.advance(60_000)
      ui.update((state) => notify(state, `A long ${level} ${long}`, level))
      assert.deepEqual(look("A long"), { fg: color, bg: theme.background })
      ui.press("escape")
      ui.advance(60_000)
      command(ui, "messages")
      assert.equal(look("A short").bg, theme.overlay)
      const { x, y } = ui.terminal.find("A long") ?? { x: 0, y: 0 }
      const time = ui.terminal.cell(x - 10, y).fg ?? "default"
      assert.equal(time, level === "info" ? theme.muted : theme[level])
    }
  })
}

test("a level keeps its colour where it can be read", () => {
  const { onedark_deep: deep, solarized_light: pale, terminal } = themes
  assert.equal(messageColor(deep, "warning", deep.overlay), deep.warning)
  assert.equal(messageColor(pale, "error", pale.overlay), pale.error)
  assert.equal(messageColor(pale, "warning", pale.overlay), pale.text)
  assert.equal(messageColor(terminal, "warning", terminal.overlay), terminal.warning)
})

test("the list opens on the newest message, and scrolls to the oldest one", () => {
  const ui = openUiTest()
  ui.update((state) => {
    for (let index = 1; index <= 60; index++) {
      notify(state, `Message number ${index}.`)
    }
  })
  command(ui, "mes")
  assert.match(ui.screen(), /number 60\./)
  assert.match(ui.screen(), / 41-60 of 60 /)
  ui.press("j")
  assert.match(ui.screen(), / 41-60 of 60 /)
  ui.press("k")
  assert.match(ui.screen(), / 40-59 of 60 /)
  ui.press("g", "g")
  assert.match(ui.screen(), /number 1\./)
  ui.press("ctrl+d")
  assert.match(ui.screen(), / 11-30 of 60 /)
  ui.press("G")
  assert.match(ui.screen(), / 41-60 of 60 /)
})

test("an empty list says so", () => {
  const ui = openUiTest()
  command(ui, "messages")
  assert.match(ui.screen(), /There has been no message yet\./)
  ui.press("j", "G", "escape")
  assert.doesNotMatch(ui.screen(), /Messages/)
})

test("an error that is shown stays when the list is closed", () => {
  const ui = openUiTest()
  ui.update((state) => notify(state, "The server closed the connection.", "error"))
  ui.press("g", "<", "escape")
  assert.equal(ui.app.state.notifications.length, 1)
  ui.press("escape")
  assert.deepEqual(ui.app.state.notifications, [])
})

test("a problem in the settings, found before the interface opens, has a time too", () => {
  const services = createFakeServices()
  const { value } = services.config.loadedSettings
  services.config.loadedSettings = {
    value,
    problems: [{ file: "config.toml", line: 1, key: "ui.them", message: "Not a setting." }],
  }
  const ui = openUiTest({ services })
  ui.press("g", "<")
  assert.match(ui.screen(), /\d\d:\d\d:\d\d {2}1 problem in config\.toml\./)
})

describe("a connection that fails", () => {
  const password = "s3cr3t-pw"
  const target = {
    host: "db.example.com",
    port: 5432,
    database: "shop",
    user: "ada",
    sslMode: "prefer",
    sslRootCert: null,
    readOnly: false,
  } as const

  test("is among the messages once its dialog is closed, without the password", async () => {
    const services = createFakeServices()
    services.connections.password = "another"
    const ui = openUiTest({ services })
    await ui.settle()
    ui.app.run(() =>
      connectToServer(ui.app, {
        target,
        password: new Secret(password),
        options: {},
        warnings: [],
      }),
    )
    await ui.settle()
    // The one of the URL is refused, then the one that is typed, then the server is gone.
    services.connections.failNext(
      new PgError({
        severity: "FATAL",
        code: "28P01",
        message: 'password authentication failed for user "ada"',
      }),
    )
    ui.terminal.type(`${password}-typed`)
    ui.press("enter")
    await ui.settle()
    services.connections.failNext(new ConnectionError("unreachable", "The host does not answer."))
    ui.terminal.type(`${password}-again`)
    ui.press("enter")
    await ui.settle()
    ui.press("escape")
    await ui.settle()

    const logged = ui.app.state.messages.log.messages.map(({ message }) => message)
    const refused = 'password authentication failed for user "ada".'
    const start = "Could not connect to db.example.com/shop."
    assert.deepEqual(logged, [
      `${start} The server refused the password of the URL: ${refused}`,
      `${start} The server refused this password: ${refused}`,
      `${start} The host does not answer.`,
    ])
    command(ui, "messages")
    assert.match(prose(ui), /The host does not answer\./)
    assert.ok(!ui.screen().includes(password))
  })
})

test("only the last messages are kept", () => {
  const log = new MessageLog()
  for (let index = 0; index < mostMessages + 5; index++) {
    log.add(String(index), "info")
  }
  assert.equal(log.messages.length, mostMessages)
  assert.equal(log.messages[0]?.message, "5")
  assert.equal(log.messages.at(-1)?.message, String(mostMessages + 4))
})
