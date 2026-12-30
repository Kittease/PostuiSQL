import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../test/helpers/ui.ts"
import { cancelledError } from "../core/index.ts"
import { type BusyOptions, busy } from "./busy.ts"

const hints = (ui: UiTest) => ui.terminal.screen().at(-1) ?? ""
const status = (ui: UiTest) => ui.terminal.screen().at(-2) ?? ""

/** Work that ends when the test says so, or when it is cancelled. */
function start(ui: UiTest, options: BusyOptions) {
  let finish = () => {}
  let aborted = false
  ui.app.run(() =>
    busy(ui.app, options, (signal) => {
      return new Promise<void>((resolve, reject) => {
        finish = resolve
        signal.addEventListener("abort", () => {
          aborted = true
          reject(cancelledError())
        })
      })
    }),
  )
  ui.terminal.settle()
  return { finish: () => finish(), aborted: () => aborted }
}

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`what is running is on the screen until it ends, at ${columns}x${rows}`, async () => {
    const ui = openUiTest({ columns, rows })
    await ui.settle()
    const before = hints(ui)
    const work = start(ui, { label: "Connecting to shop" })
    assert.match(hints(ui), /\? help {2,}⠋ Connecting to shop · Ctrl\+c cancel$/)
    assert.equal(hints(ui).length, columns - 1)
    work.finish()
    await ui.settle()
    assert.equal(hints(ui), before)
    assert.deepEqual(ui.app.state.notifications, [])
  })
}

test("the spinner turns and the time passes without a key", () => {
  const ui = openUiTest()
  start(ui, { label: "Running" })
  ui.advance(100)
  assert.match(hints(ui), /⠙ Running · Ctrl/)
  ui.advance(900)
  assert.match(hints(ui), /⠋ Running 1 s · Ctrl/)
  ui.advance(58_000)
  assert.match(hints(ui), / Running 59 s · /)
  ui.advance(6000)
  assert.match(hints(ui), / Running 1 min 05 s · /)
})

test("the work can say how far it is, and is still cancelled by the same key", async () => {
  const ui = openUiTest()
  let relabel: (label: string) => void = () => {}
  ui.app.run(() =>
    busy(ui.app, { label: "Importing 0 rows" }, (signal, change) => {
      relabel = change
      return new Promise<void>((_, reject) => {
        signal.addEventListener("abort", () => reject(cancelledError()))
      })
    }),
  )
  ui.advance(3000)
  relabel("Importing 500 rows")
  ui.terminal.settle()
  assert.match(hints(ui), / Importing 500 rows 3 s · Ctrl\+c cancel$/)
  ui.press("ctrl+c")
  relabel("Importing 1,000 rows")
  ui.terminal.settle()
  assert.match(hints(ui), / Cancelling: Importing 1,000 rows/)
  await ui.settle()
  assert.deepEqual(ui.app.state.busy, [])
})

describe("Ctrl+c", () => {
  test("cancels what is running, which is not an error", async () => {
    const ui = openUiTest()
    await ui.settle()
    const before = hints(ui)
    const work = start(ui, { label: "Running" })
    ui.press("ctrl+c")
    assert.ok(work.aborted())
    await ui.settle()
    assert.equal(hints(ui), before)
    assert.deepEqual(ui.app.state.notifications, [])
    assert.equal(ui.stops(), 0)
  })

  test("works in every mode, and while the help is open", async () => {
    for (const mode of ["normal", "insert", "visual", "command"] as const) {
      const ui = openUiTest()
      ui.update((state) => {
        state.mode = mode
      })
      const work = start(ui, { label: "Running" })
      ui.press("ctrl+c")
      assert.ok(work.aborted(), mode)
    }
    const ui = openUiTest()
    ui.press("?")
    const work = start(ui, { label: "Running" })
    assert.match(hints(ui), /Esc close +⠋ Running · Ctrl\+c cancel$/)
    ui.press("ctrl+c")
    assert.ok(work.aborted())
  })

  test("cancels what started last, then the others, and says when it takes time", async () => {
    const ui = openUiTest()
    const first = start(ui, { label: "First" })
    let stop = () => {}
    ui.app.run(() =>
      // This one hears that it is cancelled and takes its time.
      busy(ui.app, { label: "Second" }, () => {
        return new Promise<void>((_, reject) => {
          stop = () => reject(cancelledError())
        })
      }),
    )
    ui.terminal.settle()
    assert.match(hints(ui), /⠋ Second \+1 · Ctrl\+c cancel$/)
    ui.press("ctrl+c")
    assert.equal(first.aborted(), false)
    assert.match(hints(ui), /⠋ Cancelling: Second \+1 · Ctrl\+c cancel$/)
    ui.press("ctrl+c")
    assert.equal(first.aborted(), true)
    stop()
    await ui.settle()
    assert.doesNotMatch(hints(ui), /Second|First/)
  })

  test("says so when what is running cannot be cancelled", async () => {
    const ui = openUiTest()
    const work = start(ui, { label: "Applying", cancellable: false })
    assert.match(hints(ui), /⠋ Applying$/)
    ui.press("ctrl+c")
    assert.equal(work.aborted(), false)
    assert.match(status(ui), /This cannot be cancelled\. Wait for it to end\.$/)
    work.finish()
    await ui.settle()
  })

  test("does not leave the interface when nothing is running, and says how to", () => {
    const ui = openUiTest()
    ui.press("ctrl+c")
    assert.equal(ui.stops(), 0)
    assert.match(status(ui), /Nothing is running\. Press q to quit\.$/)
  })
})

test("an error ends the work and is reported", async () => {
  const ui = openUiTest()
  ui.app.run(() =>
    busy(ui.app, { label: "Running" }, () => Promise.reject(new Error("The server is gone."))),
  )
  await ui.settle()
  assert.doesNotMatch(hints(ui), /Running/)
  assert.match(status(ui), /The server is gone\.$/)
})

test("the work gives its result", async () => {
  const ui = openUiTest()
  let result = 0
  ui.app.run(async () => {
    result = await busy(ui.app, { label: "Counting" }, async () => 42)
  })
  await ui.settle()
  assert.equal(result, 42)
})

test("a long label is cut, not the hint of the help nor the key that cancels", () => {
  const ui = openUiTest({ columns: 60, rows: 16 })
  start(ui, { label: "Importing 漢字 ".repeat(10) })
  ui.advance(2000)
  assert.match(hints(ui), /^ .*\? help +⠋ Importing .*… 2 s · Ctrl\+c cancel$/)
})

for (const [name, keys] of [
  ["normal mode", []],
  ["insert mode", ["i", "x"]],
  ["visual mode", ["v"]],
  ["a search", ["/", "a"]],
] as const) {
  test(`Ctrl+c cancels what is running from the editor, in ${name}`, () => {
    const ui = openUiTest()
    ui.press("g", "5", ...keys)
    const work = start(ui, { label: "Running" })
    ui.press("ctrl+c")
    assert.ok(work.aborted())
    assert.equal(ui.stops(), 0)
  })
}

test("Ctrl+c first drops the keys of a command that is not complete", () => {
  for (const keys of [
    ["g", "5", "d"],
    ["g", "5", "g"],
    ["g", "1", "g"],
  ]) {
    const ui = openUiTest()
    ui.press(...keys)
    const work = start(ui, { label: "Running" })
    ui.press("ctrl+c")
    assert.equal(work.aborted(), false)
    ui.press("ctrl+c")
    assert.ok(work.aborted())
  }
})

test("what is running stays on the screen while a search is typed in the editor", () => {
  const ui = openUiTest()
  ui.press("g", "5", "/")
  start(ui, { label: "Running" })
  ui.terminal.type("a long pattern ".repeat(8))
  assert.match(hints(ui), /^[a-z ]+ {2,}⠋ Running · Ctrl\+c cancel$/)
  assert.ok((ui.terminal.frame.cursor?.x ?? 80) < hints(ui).indexOf("⠋"))
})
