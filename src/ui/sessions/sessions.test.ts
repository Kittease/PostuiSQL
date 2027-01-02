import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { createFakeServices, type FakeServices } from "../../core/fakes/index.ts"
import {
  ConnectionError,
  PgError,
  type Profile,
  Secret,
  type ServerSession,
} from "../../core/index.ts"
import { addNotification } from "../actions.ts"
import { bufferTitles } from "../buffers/titles.ts"
import { confirm } from "../components/dialog.ts"
import { currentItem } from "../components/list.ts"
import { disconnect } from "../session.ts"
import { describeSession, layRows, writeSeconds } from "./rows.ts"
import { sessionsDelayMs } from "./sessions.ts"
import { answerSessions, type FakeSession, sampleSessions } from "./testing.ts"

process.env.TZ = "UTC"

// Update the snapshots with: node --test --test-update-snapshots src/ui/sessions/sessions.test.ts
const asText = { serializers: [(value: string) => value] }

interface Options {
  readonly columns?: number
  readonly rows?: number
  readonly sessions?: readonly FakeSession[]
  readonly services?: FakeServices
  /** Which profile of the sample to connect to, or null for none. */
  readonly profile?: number | null
}

/** The app connected to a server with these sessions. */
async function open(options: Options = {}): Promise<UiTest> {
  const { columns = 80, rows = 24, sessions = sampleSessions, profile = 0 } = options
  const { services = createFakeServices() } = options
  await answerSessions(services.shop, sessions)
  const ui = openUiTest({ columns, rows, services })
  await ui.settle()
  if (profile !== null) {
    ui.press("g", "g", ...Array<string>(profile).fill("j"), "enter")
    await ui.settle()
  }
  return ui
}

/** Types a command, without waiting for what it starts. */
function send(ui: UiTest, line: string): void {
  ui.press(":")
  ui.terminal.type(line)
  ui.press("enter")
}

/** The app with the sessions on the screen. */
async function show(options: Options = {}): Promise<UiTest> {
  const ui = await open(options)
  send(ui, "sessions")
  await ui.settle()
  return ui
}

/** Lets promises go on, while something is paused and `settle` would never end. */
async function turn(ui: UiTest): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve)
  })
  ui.terminal.settle()
}

async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await ui.settle()
}

/** Lets the time of a reading pass. */
async function wait(ui: UiTest, ms = sessionsDelayMs): Promise<void> {
  ui.advance(ms)
  await ui.settle()
}

const view = (ui: UiTest) => ui.app.state.sessions
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
const opened = (ui: UiTest) => ui.services.connections.opened
/** The connection of the user, and that of the view. */
const user = (ui: UiTest) => opened(ui)[0]
const own = (ui: UiTest) => opened(ui)[1]
/** How many times a connection read the sessions. */
const readings = (connection: ReturnType<typeof user>) =>
  connection?.statements.filter((sql) => sql.includes("pg_stat_activity")).length ?? 0
const picked = (ui: UiTest) => {
  const list = view(ui)?.list
  return list === undefined ? undefined : Number(currentItem(list)?.id.split(" ")[0])
}
const ids = (ui: UiTest) => view(ui)?.list.items.map(({ id }) => Number(id.split(" ")[0]))
const hints = (ui: UiTest) => ui.terminal.screen().at(-1)?.trim() ?? ""
/** The screen as one line, without the borders, to find a sentence that was wrapped. */
const prose = (ui: UiTest) => ui.screen().replace(/[│╭╮╰╯─\s]+/g, " ")

describe("on the screen", () => {
  for (const [columns, rows] of [
    [60, 16],
    [80, 24],
    [160, 50],
  ] as const) {
    test(`the sessions, their details and a search at ${columns}x${rows}`, async (t) => {
      const ui = await show({ columns, rows })
      t.assert.snapshot(ui.screen(), asText)
      await press(ui, "j", "j", "j")
      assert.equal(picked(ui), 8151)
      t.assert.snapshot(ui.screen(), asText)
      ui.press("/")
      ui.terminal.type("etl")
      assert.equal(picked(ui), 8203)
      assert.match(ui.screen(), /\/etl/)
      // The processes of the server.
      assert.ok(!ids(ui)?.includes(71))
      await press(ui, "enter", ".", "G", "k")
      assert.equal(picked(ui), 71)
      assert.match(ui.screen(), /› 71 .*idle/)
      assert.match(ui.screen(), /checkpointer · started 3 h ago/)
      assert.match(ui.screen(), /8 sessions · 2 wait · 12:00:00/)
      await press(ui, ".")
      assert.equal(picked(ui), 8077)
    })
  }

  test("what the account cannot see is said above the list, and cut when it is long", async () => {
    const ui = await show()
    assert.match(prose(ui), /is hidden\. The role pg_read_all_stats shows it\./)
    const small = await show({ columns: 60, rows: 16 })
    // The list keeps most of the room.
    assert.ok((small.app.state.sessions?.list.rows ?? 0) >= 3)
  })

  test("an account that sees everything has no note", async () => {
    const ui = await show({ sessions: sampleSessions.filter(({ id }) => id !== 8077) })
    assert.doesNotMatch(prose(ui), /hidden/)
  })

  test("the columns follow the width of the screen", async () => {
    const ui = await show({ columns: 160, rows: 50 })
    assert.match(ui.screen(), /application +state/)
    ui.terminal.resize(80, 24)
    assert.doesNotMatch(ui.screen(), /application +state/)
    assert.match(ui.screen(), /database +state/)
    ui.terminal.resize(60, 16)
    assert.doesNotMatch(ui.screen(), /database +state/)
  })

  test("the session of the user has a mark, and that of the view is not there", async () => {
    const ui = await show({ columns: 160, rows: 50 })
    assert.match(ui.screen(), /PostuiSQL \(you\)/)
    const narrow = await show()
    await press(narrow, "j", "j", "j", "j", "j")
    assert.match(narrow.screen(), /PostuiSQL \(you\) · connected 3 h ago/)
  })

  test("the keys are in the hints", async () => {
    const ui = await show()
    assert.equal(hints(ui), "Enter use · y copy · R refresh · . server · / search · Esc close")
  })

  test("nobody else, and several that hold a lock", async () => {
    const ui = await show({ sessions: [] })
    assert.match(ui.screen(), /Nobody else is connected\./)
    assert.match(ui.screen(), /0 sessions · 12:00:00/)
    await press(ui, "j", "enter", "y")
    assert.ok(view(ui))
    await answerSessions(ui.services.shop, [
      { id: 10, lockers: "11,12,13" },
      { id: 14, lockers: "0" },
    ])
    await wait(ui)
    assert.match(ui.screen(), /waits for 11 \+2/)
    assert.match(ui.screen(), /waits for a lock that 11, 12, 13 hold/)
    await press(ui, "j")
    assert.match(ui.screen(), /› 14 .*waits for a lock/)
  })

  test("what MySQL and MariaDB do not tell is left out", () => {
    const session: ServerSession = {
      id: 9,
      startedAt: null,
      origin: "client",
      user: "app",
      database: null,
      application: null,
      client: "10.0.4.17",
      state: "in-transaction",
      stateSeconds: 5,
      transactionSeconds: 70,
      blockedBy: [],
      statement: null,
      statementId: null,
    }
    assert.deepEqual(describeSession(session, 0, null, true), [
      "a program from 10.0.4.17",
      "transaction open for 1 min",
      "runs nothing",
    ])
    const { header, labels } = layRows([{ id: "9 ", session, sql: null }], 116, 9)
    assert.match(header, /^id +user +database +application +state +for +statement$/)
    assert.match(labels[0] ?? "", /^9 +app +\(you\) +in transaction +5 s$/)
  })

  test("control characters of another program are not sent to the terminal", async () => {
    const ui = await show({
      sessions: [{ id: 5, user: "a\u001b[31m", application: "b\u0007", sql: "SELECT '\u001b[2J'" }],
    })
    // biome-ignore lint/suspicious/noControlCharactersInRegex: they are what is looked for.
    assert.doesNotMatch(ui.screen(), /[\u0000-\u0009\u000b-\u001f]/)
  })

  test("durations in words", () => {
    assert.deepEqual([0, 59, 60, 3599, 3600, 86_400].map(writeSeconds), [
      "0 s",
      "59 s",
      "1 min",
      "59 min",
      "1 h",
      "1 d",
    ])
  })
})

describe("its connection", () => {
  test("is another one, with the same target, and is closed with the view", async () => {
    const ui = await show()
    assert.equal(opened(ui).length, 2)
    assert.deepEqual(own(ui)?.target, user(ui)?.target)
    assert.equal(readings(user(ui)), 0)
    assert.equal(readings(own(ui)), 1)
    await press(ui, "escape")
    assert.equal(view(ui), null)
    assert.equal(own(ui)?.closed, true)
    assert.equal(user(ui)?.closed, false)
    await wait(ui, 60_000)
    assert.equal(readings(own(ui)), 1)
  })

  test("has the password of the user's", async () => {
    const ui = await open()
    ui.services.connections.password = "s3cret"
    ui.app.state.session.password = new Secret("s3cret")
    send(ui, "sessions")
    await ui.settle()
    assert.equal(opened(ui).length, 2)
    assert.match(ui.screen(), /7 sessions/)
  })

  for (const key of ["q", "ctrl+c"]) {
    test(`${key} closes the view too`, async () => {
      const ui = await show()
      await press(ui, key)
      assert.equal(view(ui), null)
      assert.equal(own(ui)?.closed, true)
      assert.equal(ui.stops(), 0)
    })
  }

  test("it opens while a statement of the user runs", async () => {
    const ui = await open()
    user(ui)?.pause()
    send(ui, "sizes")
    await turn(ui)
    assert.equal(ui.app.state.run.running, true)
    send(ui, "sessions")
    for (let round = 0; round < 20 && view(ui)?.readAt === null; round++) {
      await turn(ui)
    }
    assert.match(ui.screen(), /7 sessions · 2 wait/)
    assert.equal(ui.app.state.run.running, true)
    user(ui)?.resume()
    await ui.settle()
  })

  test("is closed when the connection of the user is", async () => {
    const ui = await show()
    ui.press("/")
    await disconnect(ui.app)
    await ui.settle()
    assert.equal(view(ui), null)
    assert.equal(ui.app.state.searching, null)
    assert.ok(opened(ui).every(({ closed }) => closed))
  })

  test("is closed when the interface closes", async () => {
    const ui = await show()
    ui.app.detach()
    await ui.app.idle()
    assert.ok(opened(ui).every(({ closed }) => closed))
  })

  for (const [how, leave] of [
    ["with the view", (ui: UiTest) => ui.press("escape")],
    ["with the connection of the user", (ui: UiTest) => ui.app.run(() => disconnect(ui.app))],
    ["with the interface", (ui: UiTest) => ui.app.detach()],
  ] as const) {
    test(`one that is still opening is given up ${how}`, async () => {
      const ui = await open()
      ui.services.connections.pause()
      send(ui, "sessions")
      assert.match(ui.screen(), /Reading the sessions…/)
      leave(ui)
      await ui.app.idle()
      ui.services.connections.resume()
      await ui.app.idle()
      assert.equal(view(ui), null)
      assert.equal(opened(ui).length, 1)
      assert.deepEqual(
        messages(ui).filter((message) => !message.startsWith("Disconnected")),
        [],
      )
    })
  }

  test("one that opens although it was given up is closed", async () => {
    const ui = await open()
    const { connections } = ui.services
    const connect = connections.connect.bind(connections)
    let go = () => {}
    const waiting = new Promise<void>((resolve) => {
      go = resolve
    })
    // A driver can be past the point where it looks at the signal.
    connections.connect = async (target, password) => {
      await waiting
      return connect(target, password)
    }
    send(ui, "sessions")
    ui.press("escape")
    go()
    await ui.settle()
    assert.equal(opened(ui).length, 2)
    assert.equal(own(ui)?.closed, true)
  })
})

describe("reading again", () => {
  test("2 s after the last answer, and never twice at once", async () => {
    const ui = await show()
    await wait(ui, sessionsDelayMs - 1)
    assert.equal(readings(own(ui)), 1)
    await wait(ui, 1)
    assert.equal(readings(own(ui)), 2)
    own(ui)?.pause()
    ui.advance(sessionsDelayMs)
    await turn(ui)
    assert.equal(readings(own(ui)), 3)
    // The server takes its time: neither the clock nor the user starts another one.
    ui.advance(9000)
    ui.press("R")
    await turn(ui)
    assert.equal(readings(own(ui)), 3)
    own(ui)?.resume()
    await ui.settle()
    await wait(ui, sessionsDelayMs - 1)
    assert.equal(readings(own(ui)), 3)
    await wait(ui, 1)
    assert.equal(readings(own(ui)), 4)
  })

  test("R reads now, and the next one comes 2 s later", async () => {
    const ui = await show()
    await wait(ui, 1500)
    await press(ui, "R")
    assert.equal(readings(own(ui)), 2)
    await wait(ui, 1500)
    assert.equal(readings(own(ui)), 2)
    await wait(ui, 500)
    assert.equal(readings(own(ui)), 3)
  })

  test("the cursor stays on its session, and goes to the next one when it is gone", async () => {
    const ui = await show()
    await press(ui, "j", "j")
    assert.equal(picked(ui), 8203)
    const { shop } = ui.services
    await answerSessions(shop, [{ id: 9000, lockers: "8203", seconds: 99 }, ...sampleSessions])
    await wait(ui)
    assert.deepEqual(ids(ui), [9000, 8165, 8170, 8203, 8151, 8122, 1, 8077])
    assert.equal(picked(ui), 8203)
    await answerSessions(
      shop,
      sampleSessions.filter(({ id }) => id !== 8203),
    )
    // One above it is gone too: what counts is the order that the user saw.
    await wait(ui)
    assert.equal(picked(ui), 8151)
  })

  test("a number given to another session is not the same session", async () => {
    const ui = await show({ sessions: [{ id: 5, state: "idle", seconds: 9 }, { id: 6 }] })
    await press(ui, "j")
    assert.equal(picked(ui), 5)
    await answerSessions(ui.services.shop, [
      { id: 5, startedAt: "2026-12-30 11:59:59.000000+00", seconds: 50 },
      { id: 6 },
    ])
    await wait(ui)
    assert.equal(picked(ui), 6)
  })

  test("it waits while a question is open", async () => {
    const ui = await show()
    ui.app.run(async () => {
      await confirm(ui.app, { title: "End", message: "Sure?", yes: "Yes" })
    })
    await turn(ui)
    await wait(ui, 10 * sessionsDelayMs)
    assert.equal(readings(own(ui)), 1)
    await press(ui, "escape")
    await wait(ui)
    assert.equal(readings(own(ui)), 2)
  })

  test("it waits while another connection is on the screen", async () => {
    const ui = await show()
    const other = ui.app.workspaces.open()
    await wait(ui, 10 * sessionsDelayMs)
    assert.equal(readings(own(ui)), 1)
    ui.app.workspaces.close(other.id)
    await wait(ui)
    assert.equal(readings(own(ui)), 2)
  })

  test("a failure leaves the list, and is in the border until it works again", async () => {
    const ui = await show()
    own(ui)?.failNext(new ConnectionError("lost", "The connection was lost."))
    await wait(ui)
    assert.match(ui.screen(), /The connection was lost\. · 12:00:00/)
    assert.match(ui.screen(), /8203/)
    assert.deepEqual(messages(ui), [])
    await wait(ui)
    assert.match(ui.screen(), /7 sessions · 2 wait · 12:00:04/)
  })

  test("its connection is opened again when the server ended it", async () => {
    const ui = await show()
    own(ui)?.drop()
    await wait(ui)
    await wait(ui)
    assert.match(ui.screen(), /7 sessions · 2 wait · 12:00:04/)
    assert.doesNotMatch(prose(ui), /No second connection/)
  })

  test("a server that takes too long is told in words", async () => {
    const ui = await show()
    own(ui)?.failNext(new PgError({ severity: "ERROR", code: "57014", message: "canceling" }))
    await wait(ui)
    assert.match(ui.screen(), /The server did not answer in 10 s\./)
  })
})

describe("without a second connection", () => {
  const full = () =>
    new PgError({ severity: "FATAL", code: "53300", message: "sorry, too many clients already" })

  test("the one of the user reads the list, and the view says so", async () => {
    const ui = await open()
    ui.services.connections.failNext(full())
    send(ui, "sessions")
    await ui.settle()
    assert.equal(opened(ui).length, 1)
    assert.equal(readings(user(ui)), 1)
    assert.match(prose(ui), /No second connection: sorry, too many clients already\. Yours reads/)
    assert.match(ui.screen(), /7 sessions/)
    // It is not tried again each time: the server has no room.
    await wait(ui)
    assert.equal(opened(ui).length, 1)
    assert.equal(readings(user(ui)), 2)
    await press(ui, "R")
    assert.equal(opened(ui).length, 2)
    assert.doesNotMatch(prose(ui), /No second connection/)
    await press(ui, "escape")
    assert.equal(user(ui)?.closed, false)
    assert.equal(own(ui)?.closed, true)
  })

  test("not in a transaction, whose end is waited for", async () => {
    const ui = await open()
    await user(ui)?.query("BEGIN")
    ui.services.connections.failNext(full())
    send(ui, "sessions")
    await ui.settle()
    assert.equal(readings(user(ui)), 0)
    assert.equal(user(ui)?.transactionState, "in-transaction")
    assert.match(ui.screen(), /Your connection is in use, or in a transaction\./)
    await user(ui)?.query("COMMIT")
    await wait(ui)
    assert.equal(readings(user(ui)), 1)
    assert.match(ui.screen(), /7 sessions/)
  })

  test("not while a statement runs", async () => {
    const ui = await open()
    user(ui)?.pause()
    send(ui, "sizes")
    await turn(ui)
    ui.services.connections.failNext(full())
    send(ui, "sessions")
    for (let round = 0; round < 20 && view(ui)?.failure === null; round++) {
      await turn(ui)
    }
    assert.match(ui.screen(), /Your connection is in use/)
    assert.equal(readings(user(ui)), 0)
    user(ui)?.resume()
    await ui.settle()
    await wait(ui)
    assert.equal(readings(user(ui)), 1)
  })
})

describe("the statement", () => {
  const sql = "UPDATE orders\nSET status = 'paid'\nWHERE id = 1042"

  for (const key of ["enter", "l"]) {
    test(`${key} puts it in a new buffer, and runs nothing`, async () => {
      const ui = await show()
      const before = bufferTitles(ui.app.state).length
      await press(ui, key)
      const { state } = ui.app
      assert.equal(view(ui), null)
      assert.equal(state.editor.vim.buffer.text, sql)
      assert.equal(state.focus, "sql")
      assert.ok(bufferTitles(state).length >= before)
      assert.equal(user(ui)?.statements.includes(sql), false)
      assert.equal(own(ui)?.closed, true)
    })
  }

  test("y copies it as it was written, and the view stays", async () => {
    const ui = await show()
    await press(ui, "y")
    assert.equal(ui.services.clipboard.text, sql)
    assert.deepEqual(messages(ui), ["Copied the statement."])
    assert.ok(view(ui))
  })

  test("there is none to take from a hidden session", async () => {
    const ui = await show()
    await press(ui, "G", "enter", "y")
    assert.ok(view(ui))
    assert.equal(ui.services.clipboard.text, "")
    assert.deepEqual(messages(ui), ["There is no statement to take from session 8077."])
  })
})

describe("a statement that seems to hold a password", () => {
  const password = "s3cr3t-pw"
  const statements = [
    `ALTER ROLE ada PASSWORD '${password}'`,
    `CREATE ROLE ada LOGIN\n  ENCRYPTED PASSWORD '${password}'`,
    // The server cuts a long statement, here inside the password.
    `ALTER ROLE ada PASSWORD '${password}`,
    `SELECT dblink_connect('host=db password=${password}')`,
  ]
  for (const [columns, rows] of [
    [80, 24],
    [160, 50],
  ] as const) {
    for (const [index, sql] of statements.entries()) {
      test(`${index + 1} is not shown, copied, opened or kept, at ${columns}x${rows}`, async () => {
        const ui = await show({ columns, rows, sessions: [{ id: 5, sql, application: "psql" }] })
        const check = () => {
          assert.ok(!ui.screen().includes("s3cr3t"), ui.screen())
          assert.ok(!JSON.stringify(ui.app.state.messages.log.messages).includes("s3cr3t"))
        }
        check()
        assert.match(ui.screen(), /\(hidden: it seems to hold a password\)/)
        await press(ui, "y")
        check()
        assert.equal(ui.services.clipboard.text, "")
        const { text } = ui.app.state.editor.vim.buffer
        await press(ui, "enter")
        check()
        assert.ok(view(ui))
        assert.equal(ui.app.state.editor.vim.buffer.text, text)
        assert.deepEqual(messages(ui), [
          "The statement of session 5 seems to hold a password, so it stays hidden.",
        ])
        // Nor does a search find it.
        ui.press("/")
        ui.terminal.type("s3cr3t")
        assert.equal(view(ui)?.list.search.missed, true)
        await press(ui, "escape", "escape")
        check()
        for (const content of ui.services.files.contents.values()) {
          assert.ok(!content.includes("s3cr3t"))
        }
      })
    }
  }
})

describe("refused", () => {
  test("without a connection", async () => {
    const ui = await open({ profile: null })
    send(ui, "sessions")
    await ui.settle()
    assert.equal(view(ui), null)
    assert.equal(opened(ui).length, 0)
    assert.deepEqual(messages(ui), [
      "Not connected. Press Enter on a profile, then type :sessions again.",
    ])
  })

  test("on an engine without sessions, with its sentence, and nothing is opened", async () => {
    const services = createFakeServices()
    const { profiles } = services.config
    profiles.items = profiles.items.map((profile): Profile => ({ ...profile, engine: "sqlite" }))
    const ui = await open({ services })
    const sent = user(ui)?.statements.length
    send(ui, "sessions")
    await ui.settle()
    assert.equal(view(ui), null)
    assert.equal(opened(ui).length, 1)
    assert.equal(user(ui)?.statements.length, sent)
    assert.deepEqual(messages(ui), [
      "SQLite has no sessions: each program opens the file by itself. Close the program that holds it.",
    ])
    send(ui, "help")
    await ui.settle()
    ui.press("/")
    ui.terminal.type(":sessions")
    assert.match(ui.screen(), /:sessions +SQLite has no sessions/)
  })

  test("nothing for a read-only profile: the view only reads", async () => {
    const ui = await show({ profile: 2 })
    assert.equal(ui.app.state.profile?.readOnly, true)
    assert.match(ui.screen(), /sessions · 2 wait/)
  })
})

test("a message is seen below the view", async () => {
  const ui = await show()
  ui.update((state) => addNotification(state, "Copied the statement.", "success", false))
  assert.match(ui.screen(), /Copied the statement\./)
})
