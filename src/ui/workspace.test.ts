import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createFakeServices } from "../core/fakes/index.ts"
import { cancelledError, defaultSettings } from "../core/index.ts"
import { createSharedStates } from "../generated/states.ts"
import { actionSets } from "./action-sets.ts"
import { notify } from "./actions.ts"
import { commandSets } from "./command-sets.ts"
import { confirm } from "./components/dialog.ts"
import { createWorkspace } from "./workspace.ts"

/** A workspace that is on no screen, and how many times it asked to be drawn. */
function open() {
  let redraws = 0
  const workspace = createWorkspace(
    createFakeServices(),
    defaultSettings,
    actionSets,
    commandSets,
    {
      id: 1,
      screen: () => ({ x: 0, y: 0, columns: 80, rows: 24 }),
      redraw: () => {
        redraws++
      },
      lendTerminal: (work) => work(),
      quit: () => {},
      close: () => {},
      guardQuit: () => {},
      workspaces: {
        open: () => assert.fail("This test opens no other workspace."),
        show: () => {},
        close: () => {},
      },
      isShown: () => false,
      everyWorkspace: () => {},
    },
    createSharedStates(),
  )
  return { workspace, app: workspace.app, redraws: () => redraws }
}

const press = (text: string) =>
  ({
    name: "char",
    text,
    base: text,
    event: "press",
    ctrl: false,
    alt: false,
    shift: false,
    alone: true,
  }) as const

describe("a workspace without a screen", () => {
  test("runs its work to the end, then asks to be drawn", async () => {
    const { workspace, app, redraws } = open()
    let finish = () => {}
    app.run(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    assert.ok(workspace.busy())
    assert.equal(redraws(), 0)
    finish()
    await workspace.idle()
    assert.ok(!workspace.busy())
    assert.equal(redraws(), 1)
  })

  test("says why its work failed, unless it was cancelled", async () => {
    const { workspace, app } = open()
    app.run(() => Promise.reject(new Error("The server closed the connection.")))
    app.run(() => Promise.reject(cancelledError()))
    await workspace.idle()
    assert.deepEqual(
      app.state.notifications.map(({ message, level }) => [message, level]),
      [["The server closed the connection.", "error"]],
    )
  })

  test("is idle while a question waits for the user", async () => {
    const { workspace, app } = open()
    app.run(async () => {
      await confirm(app, { title: "Quit", message: "Quit?" })
    })
    await workspace.idle()
    assert.equal(app.state.dialogs.length, 1)
    assert.ok(!workspace.busy())
  })
})

test("two workspaces share no state, no key and no work", async () => {
  const [first, second] = [open(), open()]
  first.app.run(() => new Promise(() => {}))
  notify(first.app.state, "Only here.", "error")
  void confirm(first.app, { title: "Quit", message: "Quit?" })
  first.app.keymap.handle(press("g"), "normal", { panel: "schema" })
  assert.equal(first.app.keymap.pending(), "g")
  assert.equal(first.app.state.dialogs.length, 1)

  assert.deepEqual(second.app.state.notifications, [])
  assert.deepEqual(second.app.state.dialogs, [])
  assert.equal(second.app.keymap.pending(), "")
  assert.ok(!second.workspace.busy())
  await second.workspace.idle()
  assert.equal(second.redraws(), 0)
})
