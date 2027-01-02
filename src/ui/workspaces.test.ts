// Several connections that are open at the same time: what is on the screen, and what stays behind.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openTwoConnections, update } from "../../test/helpers/two-connections.ts"
import { openUiTest, type UiTest } from "../../test/helpers/ui.ts"
import { snippetSql } from "../core/index.ts"
import { focusPanel, notify, openObject, setTheme } from "./actions.ts"
import { confirm } from "./components/dialog.ts"
import type { App, Feature } from "./panel.ts"
import { hidePanel } from "./panel-sizes/arrangement.ts"
import { followDelayMs } from "./queries/files.ts"
import { themes } from "./theme.ts"

const sizes = [
  [80, 24],
  [160, 50],
] as const

/** Lets go on what nothing waits for, or what a fake holds back, as far as it can. */
async function turn(ui: UiTest): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
  ui.terminal.settle()
}

/** Presses keys that start something a fake holds back, and lets it reach the fake. */
async function start(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await turn(ui)
}

/** Shows a workspace, as a key will. */
function show(ui: UiTest, app: App): void {
  app.workspaces.show(app.id)
  ui.terminal.settle()
}

const messages = ({ state }: App) => state.notifications.map(({ message }) => message)

/** What every workspace may know of the others. */
const marks = ({ state }: App) =>
  state.connections.items.map(({ name, isShown, mark }) => [name, isShown, mark])

describe("two connections", () => {
  for (const [columns, rows] of sizes) {
    test(`a statement behind ends there, and is told here, at ${columns}x${rows}`, async () => {
      const { ui, first, second } = await openTwoConnections(columns, rows)
      second.state.tab = "results"
      openObject(second.state, { kind: "query", title: "scratch" }, update)
      focusPanel(second.state, "sql")
      second.redraw()
      const connection = ui.services.connections.opened[1]
      connection?.pause()
      await start(ui, "enter")
      assert.ok(second.state.run.running)
      show(ui, first)
      const before = ui.screen()
      assert.deepEqual(marks(first), [
        ["shop-local", true, null],
        ["shop-prod", false, "running"],
      ])

      connection?.resume()
      await ui.settle()
      assert.match(ui.terminal.screen().at(-2) ?? "", /shop-prod: UPDATE 3 in \d+ ms/)
      assert.deepEqual(
        second.state.run.results.map(({ command }) => command),
        ["UPDATE 3"],
      )
      assert.deepEqual(
        first.state.run.results.map(({ command }) => command),
        ["SELECT"],
      )
      assert.deepEqual(ui.services.connections.opened[0]?.statements.includes(update), false)
      // Nothing but the line of the message moved, and the mark of what ran is gone.
      const panelsOf = (screen: string) => screen.split("\n").slice(0, -2).join("\n")
      assert.match(before, /◐ shop-prod +… repo/)
      assert.equal(panelsOf(ui.screen()), panelsOf(before).replace("… repo", "  repo"))

      show(ui, second)
      assert.match(ui.screen(), /UPDATE 3/)
      assert.deepEqual(marks(first).at(1), ["shop-prod", true, null])
    })
  }

  test("keys typed on one are never completed on the other", async () => {
    const { ui, first, second } = await openTwoConnections()
    const queued = () => [first, second].map(({ state }) => state.queue.changes.length)
    for (const app of [first, second, first, second]) {
      show(ui, app)
      ui.press("d")
      assert.equal(app.keymap.pending(), "d")
    }
    assert.deepEqual(queued(), [0, 0])
    ui.press("d")
    assert.deepEqual(queued(), [0, 1])
  })

  test("nor are those that the editor keeps", async () => {
    const { ui, first, second } = await openTwoConnections()
    const texts = () => [first, second].map(({ state }) => state.editor.vim.buffer.text)
    const before = texts()
    for (const app of [first, second]) {
      focusPanel(app.state, "sql")
    }
    for (const app of [first, second, first, second]) {
      show(ui, app)
      ui.press("d")
      assert.equal(app.state.editor.vim.pending, "d")
    }
    assert.deepEqual(texts(), before)
  })

  test("a command that is typed is given up", async () => {
    const { ui, first, second } = await openTwoConnections()
    ui.press(":")
    ui.terminal.type("q!")
    show(ui, first)
    assert.equal(second.state.commandLine.typed, null)
    ui.press("enter")
    assert.equal(ui.stops(), 0)
  })

  test("the keys after the one that shows another connection go nowhere", async () => {
    const { ui, first, second } = await openTwoConnections(80, 24, (app) => [
      {
        id: "test.go",
        description: "go to the first connection",
        bindings: [{ context: "panel:sql", keys: "ctrl+t" }],
        run: () => app.workspaces.show(1),
      },
    ])
    focusPanel(second.state, "sql")
    // The editor gives back the count and the key together.
    ui.press("3", "ctrl+t")
    assert.ok(first.isShown())
    assert.equal(first.keymap.pending(), "")
    assert.equal(second.keymap.pending(), "")
  })

  test("the theme, the settings and the layout are those of the app", async () => {
    const { ui, first, second } = await openTwoConnections()
    focusPanel(first.state, "changes")
    setTheme(second.state, "light")
    hidePanel(second.state, "changes")
    assert.notEqual(first.state.theme.background, themes.light.background)
    show(ui, first)
    assert.equal(first.state.theme.background, themes.light.background)
    assert.equal(first.state.settings.ui.theme, "light")
    assert.doesNotMatch(ui.screen(), /Changes/)
    // The panel that it was on is hidden by now.
    assert.notEqual(first.state.focus, "changes")

    const third = first.workspaces.open()
    assert.equal(third.state.settings.ui.theme, "light")
  })

  test("what was going on is where it was left, and nothing is read again", async () => {
    const { ui, first, second } = await openTwoConnections()
    ui.press("j", "j", "+")
    const screen = ui.screen()
    const sent = () => ui.services.connections.opened.map(({ statements }) => statements.length)
    const before = sent()
    show(ui, first)
    await ui.settle()
    assert.notEqual(ui.screen(), screen)
    assert.equal(first.state.zoomed, false)
    show(ui, second)
    await ui.settle()
    assert.equal(ui.screen(), screen)
    assert.deepEqual(sent(), before)
  })

  test("the rows that are left are no longer counted", async () => {
    const { ui, first, second } = await openTwoConnections()
    const grid = second.state.grid
    assert.ok(grid !== null)
    const sent = () => ui.services.connections.opened[1]?.statements.length
    const before = sent()
    show(ui, first)
    ui.advance(5000)
    await ui.settle()
    assert.equal(sent(), before)
    assert.equal(grid.isCounting, false)
  })

  test("a question behind is not drawn, and takes no key", async () => {
    const { ui, first, second } = await openTwoConnections()
    show(ui, first)
    let answer: boolean | null = null
    second.run(async () => {
      answer = await confirm(second, { title: "Overwrite the file?", message: "It exists." })
    })
    ui.terminal.settle()
    assert.doesNotMatch(ui.screen(), /Overwrite/)
    assert.deepEqual(marks(first).at(1), ["shop-prod", false, "question"])
    ui.press("y", "enter", "escape")
    await ui.settle()
    assert.equal(answer, null)
    show(ui, second)
    assert.match(ui.screen(), /Overwrite/)
    ui.press("y")
    await ui.settle()
    assert.equal(answer, true)
  })

  test("a question that was drawn takes no key once another connection is shown", async () => {
    const { ui, first, second } = await openTwoConnections()
    let answers = 0
    for (const app of [first, second]) {
      app.run(async () => {
        await confirm(app, { title: "Drop it?", message: "Drop it?" })
        answers++
      })
    }
    ui.terminal.settle()
    assert.match(ui.screen(), /Drop it\?/)
    // Without a frame between the two: what is on the screen is still the question of the other one.
    first.workspaces.show(first.id)
    await start(ui, "y")
    assert.equal(answers, 0)
    await start(ui, "y")
    assert.equal(answers, 1)
    assert.equal(second.state.dialogs.length, 1)
  })

  test("a message keeps the name of its connection alone, however often another is shown", async () => {
    const { ui, first, second } = await openTwoConnections()
    notify(second.state, "The export failed.", "error")
    for (const app of [first, second, first, second, first]) {
      show(ui, app)
    }
    const named = "shop-prod: The export failed."
    assert.deepEqual(messages(first), [named])
    // `:messages` has it once on each side: as it was said, and as it was told.
    const logged = ({ state }: App) =>
      state.messages.log.messages
        .map(({ message }) => message)
        .filter((message) => message.endsWith("The export failed."))
    assert.deepEqual(logged(second), ["The export failed."])
    assert.deepEqual(logged(first), [named])
  })

  test("a message about the layout does not follow with the name of a connection", async () => {
    const { ui, first, second } = await openTwoConnections()
    focusPanel(second.state, "changes")
    ui.terminal.settle()
    ui.press("ctrl+w", "c")
    notify(second.state, "Kept.", "error")
    show(ui, first)
    assert.deepEqual(messages(first), ["shop-prod: Kept."])
    assert.deepEqual(messages(second), [])
    assert.deepEqual(first.state.panelSizes.said, [])
  })
})

describe("closing one", () => {
  test("ends its connection alone, and shows the one before", async () => {
    const { ui, first, second } = await openTwoConnections()
    const third = first.workspaces.open()
    show(ui, first)
    show(ui, third)
    first.workspaces.close(third.id)
    assert.ok(first.isShown())
    first.workspaces.close(second.id)
    await ui.settle()
    assert.ok(first.isShown())
    const closed = ui.services.connections.opened.map((one) => one.closed)
    assert.deepEqual(closed, [false, true])
    assert.deepEqual(marks(first), [["shop-local", true, null]])
    // The last one stays, and a number that is gone is nobody's.
    first.workspaces.close(first.id)
    first.workspaces.show(second.id)
    assert.ok(first.isShown())
    assert.ok(!second.isShown())
    assert.equal(ui.services.connections.opened[0]?.closed, false)
  })

  test("keeps what it still had to say", async () => {
    const { ui, first, second } = await openTwoConnections()
    notify(second.state, "The export failed.", "error")
    first.workspaces.close(second.id)
    ui.terminal.settle()
    assert.deepEqual(messages(first), ["shop-prod: The export failed."])
  })

  test("the interface closes every connection", async () => {
    const { ui } = await openTwoConnections()
    ui.app.detach()
    await ui.app.idle()
    assert.deepEqual(
      ui.services.connections.opened.map((one) => one.closed),
      [true, true],
    )
  })

  test("the guards of every connection are asked before the interface closes", async () => {
    const { ui, first, second } = await openTwoConnections()
    openObject(first.state, { kind: "query", title: "mine" }, "")
    focusPanel(first.state, "sql")
    first.state.editor.vim.replaceText("select 1")
    second.quit()
    await ui.settle()
    assert.equal(ui.stops(), 0)
    // Over the one on the screen, though the other one has the text.
    assert.equal(second.state.dialogs.length, 1)
    ui.press("escape")
    first.workspaces.close(first.id)
    second.quit()
    assert.equal(ui.stops(), 1)
  })
})

test("a feature follows each workspace from its opening to its closing", () => {
  const calls: string[] = []
  const follower: Feature = {
    start: ({ id }) => calls.push(`start ${id}`),
    stop: ({ id }) => calls.push(`stop ${id}`),
    open: ({ id }) => calls.push(`open ${id}`),
    close: ({ id }) => calls.push(`close ${id}`),
  }
  const ui = openUiTest({ features: [follower] })
  const first = ui.app
  const second = first.workspaces.open()
  const third = first.workspaces.open()
  first.workspaces.close(second.id)
  assert.equal(third.id, 3)
  const visited: number[] = []
  second.everyWorkspace(({ id }) => visited.push(id))
  assert.deepEqual(visited, [3, 1])
  ui.app.detach()
  assert.deepEqual(calls, [
    "open 1",
    "start 1",
    "open 2",
    "open 3",
    "close 2",
    "stop 3",
    "close 1",
    "close 3",
  ])
})

test("a snippet that changes on the disk is read again in every connection", async () => {
  const { ui, first, second } = await openTwoConnections()
  const store = ui.services.config.snippets
  const [snippet] = store.items
  assert.ok(snippet !== undefined)
  const { scope, name } = snippet
  for (const { state } of [first, second]) {
    openObject(state, { kind: "snippet", scope, name }, snippetSql(snippet))
  }
  ui.advance(followDelayMs)
  await turn(ui)
  store.items = [{ ...snippet, text: "select 'changed';\n" }, ...store.items.slice(1)]
  // That of the first connection closes: the others still follow the files.
  const third = first.workspaces.open()
  first.workspaces.close(first.id)
  openObject(third.state, { kind: "snippet", scope, name }, snippetSql(snippet))
  ui.advance(followDelayMs)
  await turn(ui)
  for (const { state } of [second, third]) {
    assert.match(state.editor.vim.buffer.text, /changed/)
  }
  assert.ok(messages(third).some((text) => text.startsWith("shop-prod: ")))
  ui.app.detach()
})

test("with one connection, every workspace knows that there is one", async () => {
  const ui = openUiTest()
  await ui.settle()
  assert.deepEqual(ui.app.state.connections.items, [])
  ui.press("enter")
  await ui.settle()
  assert.deepEqual(ui.app.state.connections.items, [
    {
      id: 1,
      name: "shop-local",
      scope: "repo",
      row: "repo/shop-local",
      next: null,
      readOnly: false,
      isShown: true,
      mark: null,
      queued: 0,
      open: null,
    },
  ])
})
