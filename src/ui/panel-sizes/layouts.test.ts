// The layouts with a name: `[layout]`, `:layout` and Ctrl+w Space.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { createFakeServices, type FakeServices } from "../../core/fakes/index.ts"
import { defaultSettings, parsePanelLayout, writePanelLayout } from "../../core/index.ts"
import { openSample } from "../demo.ts"
import { chosenLayout } from "./arrangement.ts"
import { panelSizesPath } from "./panel-sizes.ts"

process.env.TZ = "UTC"

/** The lines of `[layout]`, by their names. */
type Lines = Readonly<Record<string, string>>

const samples: Lines = { focus: "5 | 6", review: "2/5 | 6" }
const builtIn = "1/2/3/4 | 5/6"

/** Puts layouts in `config.toml`, for the next time the app opens. */
function configure(services: FakeServices, lines: Lines): void {
  const layout = Object.entries(lines).map(([name, line]) => ({
    name,
    layout: parsePanelLayout(line),
  }))
  services.config.loadedSettings = { value: { ...defaultSettings, layout }, problems: [] }
}

/** Services with these layouts in `config.toml`, and that text in the file of the panels. */
function servicesWith(lines: Lines, file?: string): FakeServices {
  const services = createFakeServices()
  configure(services, lines)
  if (file !== undefined) {
    services.files.contents.set(panelSizesPath(services), file)
  }
  return services
}

async function open(services: FakeServices, columns = 160, rows = 50): Promise<UiTest> {
  const ui = openUiTest({ columns, rows, services })
  await ui.settle()
  return ui
}

/** Closes the app and opens it again, maybe with other layouts in `config.toml`. */
async function restart(ui: UiTest, lines?: Lines): Promise<UiTest> {
  ui.app.detach()
  await ui.app.idle()
  if (lines !== undefined) {
    configure(ui.services, lines)
  }
  return open(ui.services)
}

const press = (ui: UiTest, keys: string) => ui.press(...keys.split(" "))
const line = (ui: UiTest) => writePanelLayout(chosenLayout(ui.app.state))
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
const saved = (ui: UiTest) => ui.services.files.contents.get(panelSizesPath(ui.services))

/** Types a command, and gives what the app says of it. */
function command(ui: UiTest, typed: string): string {
  ui.update((state) => {
    state.notifications = []
  })
  ui.press(":")
  ui.terminal.type(typed)
  ui.press("enter")
  return messages(ui).join("\n")
}

/** The numbers of the panels on the screen. */
function shown(ui: UiTest): string {
  const titles = ["1 Profiles", "2 Schema", "3 Changes", "4 Queries", "5 ", "6 "]
  return titles
    .filter((title) => ui.terminal.find(`╭─ ${title}`) !== null)
    .map((title) => title.slice(0, 1))
    .join("")
}

/** Checks that the borders of the panels on the first and the last row fill the screen. */
function assertWhole(ui: UiTest): void {
  const lines = ui.terminal.screen()
  const { columns, rows } = ui.terminal.frame.rect
  assert.match(lines[0] ?? "", /^(╭[^╭╮]*╮)+$/)
  assert.match(lines[rows - 3] ?? "", /^(╰[^╰╯]*╯)+$/)
  assert.equal(lines[0]?.length, columns)
}

describe("default", () => {
  test("is where PostuiSQL starts, and the focus is on a panel that it shows", async () => {
    const ui = await open(servicesWith({ default: "5 | 6" }))
    assert.deepEqual([line(ui), shown(ui), ui.app.state.focus], ["5 | 6", "56", "results"])
    assert.equal(saved(await restart(ui)), undefined)
  })

  test("written as the built-in one changes nothing on the screen", async () => {
    const [one, other] = [
      await open(createFakeServices()),
      await open(servicesWith({ default: builtIn })),
    ]
    assert.equal(other.screen(), one.screen())
  })

  test("Ctrl+w s hides and shows the lists that it leaves out", async () => {
    const ui = await open(servicesWith({ default: "5 | 6" }))
    for (const expected of ["1/2/3/4 | 5 | 6", "5 | 6", "1/2/3/4 | 5 | 6"]) {
      press(ui, "ctrl+w s")
      assert.equal(line(ui), expected)
    }
  })

  test("Ctrl+w s shows the same lists after a restart, when they are those of the file", async () => {
    const services = servicesWith({ default: "-2/5 | 6" }, '{"layout":"2/5 | 6"}')
    const ui = await open(services)
    press(ui, "ctrl+w s")
    const next = await restart(ui)
    assert.equal(saved(next), '{"sidebar":[2]}\n')
    press(next, "ctrl+w s")
    assert.equal(line(next), "2/5 | 6")
  })
})

describe(":layout", () => {
  test("goes to a layout by its name, at every size", async () => {
    for (const [columns, rows] of [
      [60, 16],
      [80, 24],
      [160, 50],
    ] as const) {
      const ui = await open(servicesWith(samples), columns, rows)
      const before = ui.screen()
      for (const [name, panels] of [
        ["focus", "56"],
        ["review", "256"],
        ["default", "123456"],
      ] as const) {
        assert.equal(command(ui, `layout ${name}`), `Layout ${name}.`)
        assert.equal(shown(ui), panels, `${name} at ${columns}x${rows}`)
        assertWhole(ui)
      }
      ui.press("g", "1")
      ui.advance(5000)
      ui.advance(5000)
      assert.equal(ui.screen(), before)
    }
  })

  test("uses a line, from any panel, with or without quotes", async () => {
    const ui = await open(servicesWith(samples))
    for (const [typed, expected] of [
      ["2/5 | 6", "2/5 | 6"],
      ["  6 / ( 1/2/3/4 | 5 ) ", "6/(1/2/3/4 | 5)"],
      ['"(1/2/3/4):40 | 5:30%/6"', "(1/2/3/4):40 | 5:30%/6"],
      ["'5'", "5"],
      ["-1/2/-3 | 6", "-1/2/-3 | 6"],
    ] as const) {
      assert.equal(command(ui, `layout ${typed}`), "")
      assert.equal(line(ui), expected)
      assertWhole(ui)
    }
    assert.equal(ui.app.state.focus, "results")
  })

  test("alone, says the line as config.toml has it", async () => {
    const ui = await open(servicesWith(samples))
    assert.equal(command(ui, "layout"), `Layout default: "${builtIn}"`)
    command(ui, "layout review")
    assert.equal(command(ui, "layout"), 'Layout review: "2/5 | 6"')
    press(ui, "g 6")
    press(ui, "5 ctrl+w >")
    assert.equal(command(ui, "layout"), 'Layout review, changed: "(2/5):75 | 6"')
    ui.press("+")
    assert.equal(command(ui, "layout"), 'Layout review, changed: "(2/5):75 | 6"')
  })

  test("reset takes back the panels that the keys moved, and the message gives them again", async () => {
    const ui = await open(servicesWith(samples))
    command(ui, "layout review")
    press(ui, "g 5")
    press(ui, "ctrl+w L")
    press(ui, "ctrl+w 6 x")
    assert.equal(command(ui, "layout"), 'Layout review, changed: "2 | 5 | 6"')
    const said = command(ui, "layout reset")
    assert.equal(said, "Layout review. :layout 2 | 5 | 6 brings back the one you had.")
    assert.equal(line(ui), "2/5 | 6")
  })

  test("reset goes back to the layout with the name, and says how to undo it", async () => {
    const ui = await open(servicesWith({ review: "(2/5):70 | 6" }))
    command(ui, "layout review")
    press(ui, "ctrl+w =")
    assert.equal(line(ui), "2/5 | 6")
    assert.equal(
      command(ui, "layout reset"),
      "Layout review. :layout 2/5 | 6 brings back the one you had.",
    )
    assert.equal(line(ui), "(2/5):70 | 6")
    assert.equal(command(ui, "layout reset"), "Layout review.")
    // Without layouts in the file, it is the built-in one.
    const other = await open(createFakeServices())
    command(other, "layout 5 | 6")
    command(other, "layout reset")
    assert.equal(line(other), builtIn)
  })

  test("the message of a change gives a line that brings it back", async () => {
    const ui = await open(servicesWith(samples))
    press(ui, "g 2")
    press(ui, "ctrl+w c")
    press(ui, "7 ctrl+w >")
    const changed = line(ui)
    const said = command(ui, "layout focus")
    command(ui, /:(layout .+) brings back/.exec(said)?.[1] ?? "")
    assert.equal(line(ui), changed)
  })

  test("refuses what is wrong, says why, and changes nothing", async () => {
    const ui = await open(servicesWith(samples))
    for (const [typed, said] of [
      [
        "stacked",
        'There is no layout "stacked". Choose one of: default, focus, review. Or write one, such as 5 | 6.',
      ],
      ["5 | 7", "There is no panel 7, at character 5. The panels are 1 to 6."],
      [
        "sql | 6",
        '"s" at character 1 means nothing in a layout. Write numbers of panels with | / ( ) - : and % only.',
      ],
      ["-5 | -6", "Every panel of the layout is hidden. Remove the - before at least one of them."],
    ] as const) {
      assert.equal(command(ui, `layout ${typed}`), said)
      assert.equal(ui.app.state.notifications[0]?.level, "error")
      assert.equal(line(ui), builtIn)
    }
  })

  test("does nothing while a panel is zoomed, and says why", async () => {
    const ui = await open(servicesWith(samples))
    ui.press("+")
    for (const typed of ["layout focus", "layout reset", "layout 5 | 6"]) {
      assert.equal(
        command(ui, typed),
        "A zoomed panel has all the room. Leave the zoom to change the layout.",
      )
    }
    ui.press("+")
    assert.equal(line(ui), builtIn)
  })

  test("moves the focus out of a panel that the layout hides", async () => {
    const ui = await open(servicesWith(samples))
    for (const keys of ["g 5", "g 6", "g 2"]) {
      press(ui, keys)
    }
    command(ui, "layout focus")
    assert.equal(ui.app.state.focus, "results")
    press(ui, "g 5")
    command(ui, "layout review")
    assert.equal(ui.app.state.focus, "sql")
  })

  test("Ctrl+w s forgets the lists of the layout before", async () => {
    const ui = await open(servicesWith(samples))
    command(ui, "layout review")
    press(ui, "ctrl+w s")
    command(ui, "layout focus")
    press(ui, "ctrl+w s")
    assert.equal(line(ui), "1/2/3/4 | 5 | 6")
  })
})

describe("Ctrl+w Space", () => {
  test("goes through the names, default first, and comes back to it", async () => {
    const ui = await open(servicesWith({ focus: "5 | 6", default: "1/2 | 5/6", wide: "6/5" }))
    for (const [keys, expected] of [
      ["ctrl+w space", "focus"],
      ["ctrl+w space", "wide"],
      ["ctrl+w space", "default"],
      ["2 ctrl+w space", "wide"],
      ["ctrl+w 3 space", "wide"],
      ["9 9 9 ctrl+w space", "wide"],
      ["ctrl+w space", "default"],
    ] as const) {
      press(ui, keys)
      // The names that were said before do not wait for their turn.
      assert.deepEqual(messages(ui), [`Layout ${expected}.`], keys)
    }
    assert.equal(line(ui), "1/2 | 5/6")
  })

  test("works in the SQL editor, and leaves the name of what was changed", async () => {
    const ui = await open(servicesWith(samples))
    press(ui, "g 5")
    press(ui, "3 ctrl+w +")
    const changed = line(ui)
    press(ui, "ctrl+w space")
    assert.deepEqual(messages(ui), [
      `Layout focus. :layout ${changed} brings back the one you had.`,
    ])
    assert.equal(ui.app.state.focus, "sql")
  })

  test("says that there is no other one, and keeps what was changed", async () => {
    const ui = await open(createFakeServices())
    command(ui, "layout 5 | 6")
    press(ui, "ctrl+w space")
    assert.deepEqual(messages(ui), [
      "There is no other layout. Add some to [layout] in config.toml.",
    ])
    assert.equal(line(ui), "5 | 6")
  })

  test("does nothing while a panel is zoomed, and says why", async () => {
    const ui = await open(servicesWith(samples))
    press(ui, "+")
    press(ui, "ctrl+w space")
    assert.deepEqual(messages(ui), [
      "A zoomed panel has all the room. Leave the zoom to change the layout.",
    ])
    assert.equal(line(ui), builtIn)
  })
})

test("with a report open, a layout of SQL alone is refused, and the key goes over it", async () => {
  const ui = await open(servicesWith({ query: "5", focus: "5 | 6" }))
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  command(ui, "report sales-dashboard")
  await ui.settle()
  for (const typed of ["layout query", "layout 5"]) {
    assert.equal(
      command(ui, typed),
      "This layout only shows SQL, which the report hides. Close the report to use it.",
    )
  }
  press(ui, "ctrl+w space")
  assert.deepEqual([line(ui), shown(ui)], ["5 | 6", "6"])
  assertWhole(ui)
  ui.press("escape", "escape", "escape")
  await ui.settle()
  assert.equal(shown(ui), "56")
})

describe("the next time", () => {
  test("the name is there, and an edit of config.toml is followed", async () => {
    const ui = await open(servicesWith(samples))
    command(ui, "layout review")
    const next = await restart(ui, { review: "2 | 5/6" })
    assert.equal(saved(next), '{"name":"review"}\n')
    assert.equal(line(next), "2 | 5/6")
    command(next, "layout default")
    const last = await restart(next, { default: "5 | 6" })
    assert.equal(saved(last), "{}\n")
    assert.equal(line(last), "5 | 6")
  })

  test("what was changed wins over config.toml, until reset", async () => {
    const ui = await open(servicesWith(samples))
    command(ui, "layout review")
    press(ui, "g 5")
    press(ui, "5 ctrl+w >")
    const next = await restart(ui, { review: "2 | 5/6" })
    assert.equal(saved(next), '{"name":"review","layout":"(2/5):85 | 6"}\n')
    assert.equal(line(next), "(2/5):85 | 6")
    command(next, "layout reset")
    assert.equal(line(next), "2 | 5/6")
    assert.equal(saved(await restart(next)), '{"name":"review"}\n')
  })

  test("a layout that was copied to config.toml counts as no change any more", async () => {
    const ui = await open(createFakeServices())
    command(ui, "layout 2/5 | 6")
    const next = await restart(ui, { default: "2/5 | 6" })
    assert.equal(command(next, "layout"), 'Layout default: "2/5 | 6"')
    const last = await restart(next, { default: "5 | 6" })
    assert.equal(saved(last), "{}\n")
    assert.equal(line(last), "5 | 6")
  })

  test("a name that no file has counts as default, and is kept for the repository that has it", async () => {
    const ui = await open(servicesWith({ focus: "5 | 6" }, '{"name":"team"}'))
    assert.equal(line(ui), builtIn)
    assert.equal(command(ui, "layout"), `Layout default: "${builtIn}"`)
    const next = await restart(ui, { team: "6/5" })
    assert.equal(line(next), "6/5")
    const other = await restart(next, { focus: "5 | 6" })
    press(other, "ctrl+w space")
    assert.deepEqual(messages(other), ["Layout focus."])
  })

  test("a wrong name in the file counts as default", async () => {
    for (const file of ['{"name":5}', '{"name":"5 | 6"}', '{"name":""}', '["focus"]', "null"]) {
      assert.equal(line(await open(servicesWith(samples, file))), builtIn, file)
    }
  })
})

test(":set does not change a named layout, and says what does", async () => {
  const ui = await open(servicesWith(samples))
  for (const typed of ["set layout.focus 5", "set layout.focus", "set layout"]) {
    assert.equal(
      command(ui, typed),
      "Named layouts are read when PostuiSQL opens. Type :layout and a line, such as 5 | 6, to use one now.",
    )
  }
  assert.equal(line(ui), builtIn)
})

test("a layout that the screen has no room for is told, and changes with the room", async () => {
  const ui = await open(servicesWith({ row: "1/2/3/4 | 5 | 6" }), 80, 24)
  command(ui, "layout row")
  await ui.settle()
  assert.deepEqual(messages(ui), [
    "Layout row.",
    "No room for every panel: g1 to g6 show the others.",
  ])
  assert.equal(shown(ui).length, 5)
  ui.terminal.resize(160, 50)
  assert.equal(shown(ui), "123456")
})

test("the help lists the key and the command", async () => {
  const ui = await open(createFakeServices(), 80, 24)
  ui.press("?", "/")
  ui.terminal.type("next layout")
  assert.match(ui.screen(), /Ctrl\+w Space +go to the next layout of config\.toml/)
  ui.press("escape", "/")
  ui.terminal.type(":layout")
  assert.match(ui.screen(), /:layout \[name\] +use a layout or a line, reset it, or show it /)
})
