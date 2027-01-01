import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../test/helpers/ui.ts"
import { createFakeServices } from "../core/fakes/index.ts"
import { PgError, RefusedError } from "../core/index.ts"
import { explainError, guardEdits, mayEdit } from "./capability.ts"
import type { ActionSet } from "./panel.ts"

const readOnlyMessage = "This profile is read-only. Connect with another one to edit."

const hints = (ui: UiTest) => ui.terminal.screen().at(-1)?.trim() ?? ""
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)

/** Opens the app with actions that count what they do, and connects to a profile of the sample. */
async function connected(
  name: "shop-local" | "shop-prod",
  { columns = 80, rows = 24, lock = null as string | null } = {},
) {
  const done: string[] = []
  const actions: ActionSet = ({ state }) => [
    {
      id: "sample.delete",
      description: "delete the row",
      hint: { label: "delete row", panel: "queries", pinned: true },
      bindings: [{ context: "panel:queries", keys: "x x" }],
      edits: true,
      run: ({ count }) => {
        if (mayEdit(state, lock)) {
          done.push(`delete ${count}`)
        }
      },
    },
    {
      id: "sample.look",
      description: "look at the row",
      hint: { label: "look", panel: "queries", pinned: true },
      bindings: [{ context: "panel:queries", keys: "o" }],
      run: () => done.push("look"),
    },
  ]
  const ui = openUiTest({ columns, rows, actions, services: createFakeServices() })
  await ui.settle()
  ui.press(name === "shop-prod" ? "G" : "0", "enter")
  await ui.settle()
  assert.equal(ui.app.state.profile?.name, name)
  ui.press("g", "4")
  return { ui, done }
}

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`a read-only profile refuses an action that edits, and says so, at ${columns}x${rows}`, async () => {
    const { ui, done } = await connected("shop-prod", { columns, rows })
    assert.match(ui.screen(), /● shop-prod +RO user/)
    assert.match(ui.screen(), /shop-prod {3}READ-ONLY /)
    assert.doesNotMatch(hints(ui), /delete row/)
    assert.match(hints(ui), /o look/)
    ui.press("3", "x", "x")
    assert.deepEqual(done, [])
    assert.deepEqual(messages(ui), [readOnlyMessage])
    assert.ok(ui.screen().includes(readOnlyMessage))
    ui.press("o")
    assert.deepEqual(done, ["look"])
  })
}

test("a writable profile runs it, with its count and its hint", async () => {
  const { ui, done } = await connected("shop-local")
  assert.match(hints(ui), /x ?x delete row/)
  ui.press("3", "x", "x")
  assert.deepEqual(done, ["delete 3"])
  assert.deepEqual(messages(ui), [])
})

test("the check follows the profile when the connection changes", async () => {
  const { ui, done } = await connected("shop-prod")
  ui.press("g", "1", "g", "g", "enter")
  await ui.settle()
  ui.press("g", "4", "x", "x")
  assert.deepEqual(done, ["delete 1"])
  assert.match(hints(ui), /delete row/)
})

test("what is locked is refused with its reason, after the one of the profile", async () => {
  const lock = "customers.id is not in the result"
  for (const [name, message] of [
    ["shop-local", `${lock}.`],
    ["shop-prod", readOnlyMessage],
  ] as const) {
    const { ui, done } = await connected(name, { lock })
    ui.press("x", "x")
    assert.deepEqual(done, [])
    assert.deepEqual(messages(ui), [message])
  }
})

test("a hint keeps its own conditions", async () => {
  let useful = false
  const ui = openUiTest({
    actions: () => [
      {
        id: "sample.paste",
        description: "paste",
        hint: { label: "paste rows", panel: "profiles", pinned: true, when: () => useful },
        bindings: [{ context: "global", keys: "P" }],
        edits: true,
        run: () => {},
      },
    ],
  })
  await ui.settle()
  assert.doesNotMatch(hints(ui), /paste rows/)
  useful = true
  ui.update(() => {})
  assert.match(hints(ui), /\? help.*P paste rows$|P paste rows.*\? help$/)
  ui.press("tab")
  assert.doesNotMatch(hints(ui), /paste rows/)
})

test("an action that edits still leaves its keys to the contexts around", () => {
  const ui = openUiTest()
  const guarded = guardEdits(ui.app.state, {
    id: "sample.delete",
    description: "delete the row",
    bindings: [{ context: "panel:queries", keys: "d d" }],
    edits: true,
    yields: () => true,
    run: () => {},
  })
  assert.equal(guarded.yields?.(), true)
})

describe("a statement the session refuses", () => {
  const run = async (name: "shop-local" | "shop-prod", sql: string) => {
    const { ui } = await connected(name)
    ui.app.run(async () => {
      await ui.app.state.session.connection?.query(sql)
    })
    await ui.settle()
    return ui
  }

  test("by the server is explained by the profile", async () => {
    const ui = await run("shop-prod", "DELETE FROM orders")
    assert.deepEqual(messages(ui), [
      "This profile is read-only: cannot execute DELETE in a read-only transaction.",
    ])
    assert.match(ui.screen(), /This profile is read-only: /)
  })

  test("by a server that ends its message with a full stop has only one", async () => {
    const { ui } = await connected("shop-prod")
    const message = "Cannot execute statement in a READ ONLY transaction."
    const error = new PgError({ severity: "ERROR", code: "25006", message })
    assert.equal(explainError(ui.app.state, error), `This profile is read-only: ${message}`)
  })

  test("in a read-only transaction of the user keeps the message of the server", async () => {
    const ui = await run("shop-local", "BEGIN READ ONLY; DELETE FROM orders")
    assert.deepEqual(messages(ui), ["cannot execute DELETE in a read-only transaction"])
  })

  test("for another reason keeps its message", async () => {
    const { ui } = await connected("shop-prod")
    const refused = "Changing the role (ROLE) is refused here, where statements can only read."
    const missing = 'relation "nowhere" does not exist'
    ui.app.run(() => Promise.reject(new RefusedError(refused)))
    ui.app.run(() =>
      Promise.reject(new PgError({ severity: "ERROR", code: "42P01", message: missing })),
    )
    await ui.settle()
    assert.deepEqual(messages(ui), [refused, missing])
  })
})
