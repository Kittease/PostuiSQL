// The messages about the layout, which leave as soon as the screen says something else.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { createFakeServices } from "../../core/fakes/index.ts"
import { defaultSettings, parsePanelLayout } from "../../core/index.ts"
import { notify } from "../actions.ts"
import { openSample } from "../demo.ts"
import { closeReport } from "../report/report.state.ts"
import { panelSizesPath } from "./panel-sizes.ts"

const noRoom = "No room for every panel: g1 to g6 show the others."
const hidden6 = "Panel 6 is hidden. g6 shows it again."

/** The app at 80x24 unless given, with a layout in its file, and `review` in `config.toml`. */
async function open(line = "1/2/3/4 | 5/6", columns = 80, rows = 24): Promise<UiTest> {
  const services = createFakeServices()
  services.files.contents.set(panelSizesPath(services), JSON.stringify({ layout: line }))
  const layout = [{ name: "review", layout: parsePanelLayout("2/5 | 6") }]
  services.config.loadedSettings = { value: { ...defaultSettings, layout }, problems: [] }
  const ui = openUiTest({ columns, rows, services })
  await ui.settle()
  return ui
}

const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)

/** Presses keys, or types a command when it starts with `:`. */
function follow(ui: UiTest, step: string): void {
  if (step.startsWith(":")) {
    ui.press(":")
    ui.terminal.type(step.slice(1))
    ui.press("enter")
  } else {
    ui.press(...step.split(" "))
  }
}

describe("at 80x24", () => {
  test("a panel that is shown again is no longer said to be hidden", async () => {
    for (const step of ["g 6", ":layout 5 | 6", ":layout reset", "ctrl+w space"]) {
      const ui = await open()
      follow(ui, "g 6")
      follow(ui, "ctrl+w c")
      assert.match(ui.screen(), /Panel 6 is hidden\. g6 shows it again\./)
      follow(ui, step)
      assert.notEqual(ui.terminal.find("╭─ 6 "), null, step)
      assert.doesNotMatch(ui.screen(), /is hidden/, step)
      assert.ok(!messages(ui).includes(hidden6), step)
    }
  })

  test("a panel that stays hidden is said to be for the usual time", async () => {
    const ui = await open()
    follow(ui, "g 6")
    follow(ui, "ctrl+w c")
    for (const step of ["g 2", "tab", "ctrl+w s", "ctrl+w s", "+", "+"]) {
      follow(ui, step)
      assert.deepEqual(messages(ui), [hidden6], step)
    }
    ui.advance(3999)
    assert.deepEqual(messages(ui), [hidden6])
    ui.advance(1)
    assert.deepEqual(messages(ui), [])
  })

  test("the want of room is no longer told once every panel is there", async () => {
    const wider = (ui: UiTest) => ui.terminal.resize(86, 24)
    const pressing = (steps: readonly string[]) => (ui: UiTest) => {
      for (const step of steps) {
        follow(ui, step)
      }
    }
    for (const [name, change] of [
      ["wider", wider],
      ["hide", pressing(["g 5", "ctrl+w c"])],
      ["hide the lists", pressing(["ctrl+w s"])],
      ["move", pressing(["g 5", "ctrl+w J"])],
      ["another layout", pressing([":layout reset"])],
    ] as const) {
      const ui = await open("1/2/3/4 | 5 | 6")
      assert.match(ui.screen(), /No room for every panel/)
      change(ui)
      assert.ok(!messages(ui).includes(noRoom), name)
      assert.doesNotMatch(ui.screen(), /No room/, name)
    }
  })

  test("the want of room is still told while a panel is missing", async () => {
    const ui = await open("1/2/3/4 | 5 | 6")
    for (const step of ["g 5", "g 6", "ctrl+w x"]) {
      follow(ui, step)
      assert.deepEqual(messages(ui), [noRoom], step)
    }
    ui.terminal.resize(85, 24)
    assert.deepEqual(messages(ui), [noRoom])
  })

  test("a message of something else stays, with its time and the number of those waiting", async () => {
    const ui = await open()
    ui.update((state) => {
      notify(state, "Copied.")
      notify(state, "Panel 6 is a fine panel.")
    })
    follow(ui, "g 6")
    follow(ui, "ctrl+w c")
    assert.match(ui.screen(), / {2}Copied\. \+2 *$/m)
    ui.advance(3000)
    follow(ui, "g 6")
    assert.match(ui.screen(), / {2}Copied\. \+1 *$/m)
    ui.advance(999)
    assert.match(ui.screen(), / {2}Copied\. \+1 *$/m)
    ui.advance(1)
    assert.match(ui.screen(), / {2}Panel 6 is a fine panel\. *$/m)
    ui.advance(4000)
    assert.deepEqual(messages(ui), [])
  })

  test("an error in front stays, and the one behind it takes its place", async () => {
    const ui = await open()
    follow(ui, "g 6")
    follow(ui, "ctrl+w c")
    ui.update((state) => notify(state, "The server closed the connection.", "error"))
    follow(ui, "g 6")
    assert.deepEqual(messages(ui), ["The server closed the connection."])
  })
})

test("what left before it was read is told the next time, and only then", async () => {
  const ui = await open()
  const fail = () => ui.update((state) => notify(state, "The connection is lost.", "error"))
  fail()
  follow(ui, "g 6")
  follow(ui, "ctrl+w c")
  follow(ui, "g 6")
  follow(ui, "escape")
  follow(ui, "ctrl+w c")
  assert.deepEqual(messages(ui), [hidden6])
  follow(ui, "g 6")
  follow(ui, "ctrl+w c")
  assert.deepEqual(messages(ui), [])

  fail()
  follow(ui, ":layout 1/2/3/4 | 5 | 6")
  await ui.settle()
  assert.deepEqual(messages(ui), ["The connection is lost.", noRoom])
  ui.terminal.resize(160, 50)
  follow(ui, "escape")
  assert.deepEqual(messages(ui), [])
  ui.terminal.resize(80, 24)
  await ui.settle()
  assert.deepEqual(messages(ui), [noRoom])
})

describe("each other message leaves with what makes it untrue, and not before", () => {
  for (const { line, asked, said, stays, leaves } of [
    {
      line: "1/2/3/4 | 5/6",
      asked: ["+", "ctrl+w c"],
      said: "A zoomed panel has all the room. Leave the zoom to hide it.",
      stays: "g 2",
      leaves: "+",
    },
    {
      line: "1/2/3/4 | 5/6",
      asked: ["+", "ctrl+w x"],
      said: "A zoomed panel has all the room. Leave the zoom to move it.",
      stays: "tab",
      leaves: "+",
    },
    {
      line: "1/2/3/4 | 5/6",
      asked: ["+", "ctrl+w >"],
      said: "A zoomed panel has all the room. Leave the zoom to resize it.",
      stays: "tab",
      leaves: "+",
    },
    {
      line: "1/2/3/4 | 5/6",
      asked: ["+", "ctrl+w s"],
      said: "A zoomed panel has all the room. Leave the zoom to hide or show the sidebar.",
      stays: "tab",
      leaves: "+",
    },
    {
      line: "1/2/3/4 | 5/6",
      asked: ["+", "ctrl+w space"],
      said: "A zoomed panel has all the room. Leave the zoom to change the layout.",
      stays: "tab",
      leaves: "+",
    },
    {
      line: "5",
      asked: ["ctrl+w c"],
      said: "This is the only panel shown, so it stays. Show another one to hide it.",
      stays: "+",
      leaves: "g 6",
    },
    {
      line: "5",
      asked: ["ctrl+w x"],
      said: "This is the only panel shown, so it cannot move. Show another one to move it.",
      stays: "+",
      leaves: "g 2",
    },
    {
      line: "1/2",
      asked: ["ctrl+w s"],
      said: "Only the sidebar is shown. Show SQL with g5 or Results with g6 to hide it.",
      stays: "g 3",
      leaves: "g 5",
    },
    {
      line: "5/6",
      asked: ["ctrl+w >"],
      said: "The sidebar is hidden, so no width can change. Ctrl+w s shows it again.",
      stays: "tab",
      leaves: "ctrl+w s",
    },
    {
      line: "5/6",
      asked: ["ctrl+w >"],
      said: "The sidebar is hidden, so no width can change. Ctrl+w s shows it again.",
      stays: "ctrl+w x",
      // The sidebar is still hidden, but SQL and Results are now side by side.
      leaves: "ctrl+w L",
    },
    {
      line: "6/(1/2/3/4 | 5)",
      asked: ["g 6", "ctrl+w >"],
      said: "No panel is on the left or the right of this one, so its width cannot change.",
      stays: "3 ctrl+w +",
      // "This one" would now be a panel that has a neighbour.
      leaves: "g 5",
    },
    {
      line: "6/(1/2/3/4 | 5)",
      asked: ["g 6", "ctrl+w >"],
      said: "No panel is on the left or the right of this one, so its width cannot change.",
      stays: "ctrl+w =",
      leaves: "ctrl+w H",
    },
    {
      line: "1/2/3/4 | 5/6",
      asked: ["g 5", "5 ctrl+w x"],
      said: "Panel 5 is this one. Type the number of another panel.",
      stays: "ctrl+w x",
      leaves: "g 6",
    },
    {
      line: "1/2/4 | 5/6",
      asked: ["g 5", "3 ctrl+w x"],
      said: "Panel 3 is hidden. g3 shows it again.",
      stays: "ctrl+w x",
      leaves: "g 3",
    },
    {
      line: "1/2/3/4 | 5/6",
      asked: [":layout"],
      said: 'Layout default: "1/2/3/4 | 5/6"',
      stays: "g 5",
      leaves: "ctrl+w x",
    },
    {
      line: "5 | 6",
      asked: [":layout reset"],
      said: "Layout default. :layout 5 | 6 brings back the one you had.",
      stays: "ctrl+w x",
      leaves: ":layout 5 | 6",
    },
  ]) {
    test(`${said} (${leaves})`, async () => {
      const ui = await open(line)
      for (const step of asked) {
        follow(ui, step)
      }
      assert.deepEqual(messages(ui), [said])
      follow(ui, stays)
      assert.deepEqual(messages(ui), [said], stays)
      follow(ui, leaves)
      assert.ok(!messages(ui).includes(said), leaves)
    })
  }

  test("those about a report leave when it closes", async () => {
    const ui = await open("1/2/3/4 | 5/6")
    ui.app.run(() => openSample(ui.app))
    await ui.settle()
    follow(ui, ":report sales-dashboard")
    await ui.settle()
    ui.update((state) => {
      state.notifications = []
    })
    follow(ui, "5 ctrl+w x")
    follow(ui, ":layout 5")
    const said = [
      "The report hides panel 5. Close it to move a panel there.",
      "This layout only shows SQL, which the report hides. Close the report to use it.",
    ]
    assert.deepEqual(messages(ui), said)
    follow(ui, "g 2")
    assert.deepEqual(messages(ui), said)
    ui.update(closeReport)
    assert.deepEqual(messages(ui), [])
  })
})

test("going to a layout that is what the user had does not offer to bring it back", async () => {
  const ui = await open("2/5 | 6")
  follow(ui, ":layout review")
  assert.deepEqual(messages(ui), ["Layout review."])
})

test("a mistake in what was typed stays until Escape, whatever the layout becomes", async () => {
  const ui = await open()
  follow(ui, ":layout 5 | 7")
  follow(ui, "ctrl+w s")
  assert.deepEqual(messages(ui), ["There is no panel 7, at character 5. The panels are 1 to 6."])
})

test("a message is asked on a screen that is too small for any panel", async () => {
  for (const line of ["6/(1/2/3/4 | 5)", "5/6", "1/2/3/4 | 5 | 6"]) {
    const ui = await open(line)
    follow(ui, "g 6")
    follow(ui, "ctrl+w >")
    const before = messages(ui)
    for (const [columns, rows] of [
      [59, 16],
      [1, 1],
      [80, 24],
    ] as const) {
      ui.terminal.resize(columns, rows)
    }
    assert.deepEqual(messages(ui), before, line)
  }
})
