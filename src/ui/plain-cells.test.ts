import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { openUiTest, type UiTest } from "../../test/helpers/ui.ts"
import { focusPanel, showTab } from "./actions.ts"
import { openSample } from "./demo.ts"
import { asciiOf } from "./plain-cells.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/plain-cells.test.ts
const asText = { serializers: [(value: string) => value] }

async function openDemo(ui: UiTest): Promise<void> {
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
}

function command(ui: UiTest, line: string): void {
  ui.press(":")
  ui.terminal.type(line)
  ui.press("enter")
}

/** The screen without its last line, the key hints: any feature that adds a key changes it. */
const withoutHints = (ui: UiTest) => ui.screen().split("\n").slice(0, -1).join("\n")

/** Queues a new row above 1063 and the deletion of 1062, which keeps the cursor. */
async function queueRows(ui: UiTest): Promise<void> {
  await openDemo(ui)
  for (const keys of [["j", "o"], ["escape"], ["j", "j", "d", "d"]]) {
    ui.press(...keys)
    await ui.settle()
  }
}

const isAscii = (text: string) => /^[\n -~]*$/.test(text)

describe("ui.glyphs = ascii", () => {
  for (const [columns, rows] of [
    [80, 24],
    [160, 50],
  ] as const) {
    test(`draws everything in ASCII at ${columns}x${rows}`, async (t) => {
      const ui = openUiTest({ columns, rows })
      await openDemo(ui)
      const before = ui.screen()
      command(ui, "set ui.glyphs ascii")
      ui.advance(60_000)
      assert.ok(isAscii(ui.screen()), ui.screen())
      t.assert.snapshot(withoutHints(ui), asText)
      for (const tab of ["structure", "chart", "explain", "relations", "results"] as const) {
        ui.update((state) => showTab(state, tab))
        await ui.settle()
        assert.ok(isAscii(ui.screen()), ui.screen())
      }
      ui.press("?")
      assert.ok(isAscii(ui.screen()), ui.screen())
      ui.press("escape")
      command(ui, "set ui.glyphs unicode")
      ui.advance(60_000)
      assert.equal(ui.screen(), before)
    })

    test(`tells new and deleted rows from the others at ${columns}x${rows}`, async () => {
      const ui = openUiTest({ columns, rows })
      await queueRows(ui)
      command(ui, "set ui.glyphs ascii")
      assert.ok(isAscii(ui.screen()), ui.screen())
      assert.match(ui.screen(), /\| {3}\. +1064 .*\n.*\| \+ +DEFAULT .*\n.*\| {3}\. +1063 /)
      assert.match(ui.screen(), /\| - \. +1062 /)
      assert.match(ui.screen(), /\| \+ ! new row needs /)
    })
  }

  test("says that there is not enough room as it does otherwise", async () => {
    const ui = openUiTest({ columns: 40, rows: 10 })
    command(ui, "set ui.glyphs ascii")
    const sentence = ui.screen().trim().split(/\s+/).join(" ")
    assert.match(sentence, /^PostuiSQL needs a terminal of at least 60x16\. This one is 40x10/)
  })

  test("leaves the letters of the data", () => {
    for (const letter of "é漢ßЖ€") {
      const point = letter.codePointAt(0) ?? 0
      assert.equal(asciiOf(point), point)
    }
  })

  test("has a character for every glyph of the interface", () => {
    const root = fileURLToPath(new URL("..", import.meta.url))
    const files = globSync("ui/**/*.ts", { cwd: root }).filter(
      (file) => !/(\.test|testing)\.ts$/.test(file),
    )
    assert.ok(files.length > 50)
    for (const file of files) {
      // The table of the glyphs itself, and comments, which are not drawn.
      const code = readFileSync(`${root}/${file}`, "utf8").replace(/^\s*(\/\/|\/?\*).*$/gm, "")
      for (const glyph of code) {
        const shown = asciiOf(glyph.codePointAt(0) ?? 0)
        assert.ok(shown < 0x80, `${file}: ${glyph} has no ASCII character in plain-cells.ts`)
      }
    }
  })

  test("keeps the shape of the lines drawn with dots", () => {
    const shown = (glyphs: string) =>
      [...glyphs].map((glyph) => String.fromCharCode(asciiOf(glyph.codePointAt(0) ?? 0))).join("")
    assert.equal(shown("⠀⠉⣀⣿"), " '.:")
  })
})

describe("without colours", () => {
  /** The texts drawn with an attribute, row by row. */
  function marked(
    { terminal }: UiTest,
    attribute: "inverse" | "underline" | "italic" | "strikethrough",
  ): string[] {
    const { columns, rows } = terminal.frame.rect
    const found: string[] = []
    for (let y = 0; y < rows; y++) {
      let text = ""
      for (let x = 0; x < columns; x++) {
        const cell = terminal.cell(x, y)
        text += cell[attribute] ? cell.text : "\n"
      }
      found.push(...text.split(/\n+/).filter((part) => part !== ""))
    }
    return found.map((text) => text.trim()).filter((text) => text !== "")
  }

  for (const theme of [undefined, "dark", "light"] as const) {
    test(`the cursor is still visible with ${theme ?? "the default theme"}`, async () => {
      const ui = openUiTest({ colors: "none", ...(theme === undefined ? {} : { theme }) })
      await openDemo(ui)
      const cell = marked(ui, "inverse")
      assert.ok(cell.includes("NORMAL"), cell.join("|"))
      assert.ok(cell.includes("Results"), cell.join("|"))
      assert.ok(cell.includes("1064"), cell.join("|"))
      ui.update((state) => focusPanel(state, "profiles"))
      assert.ok(marked(ui, "inverse").some((text) => /shop-local/.test(text)))
      // The current cell of the grid, which no longer has the focus.
      assert.ok(marked(ui, "underline").includes("1064"))
    })
  }

  for (const [columns, rows] of [
    [80, 24],
    [160, 50],
  ] as const) {
    test(`new and deleted rows are still visible at ${columns}x${rows}`, async () => {
      const ui = openUiTest({ columns, rows, colors: "none" })
      await queueRows(ui)
      assert.match(ui.screen(), /│ \+ +DEFAULT /)
      assert.match(ui.screen(), /│ - ◻ +1062 /)
      const italic = marked(ui, "italic")
      assert.ok(italic.filter((text) => text === "DEFAULT").length >= 4, italic.join("|"))
      // The cell under the cursor is crossed out as the others, and in reverse too.
      const crossed = marked(ui, "strikethrough")
      assert.deepEqual(crossed.slice(0, 4), ["1062", "17", "refunded", "310.49"])
      assert.ok(marked(ui, "inverse").includes("1062"))
    })
  }

  test("the button that Enter presses is in reverse", async () => {
    const ui = openUiTest({ colors: "none" })
    await openDemo(ui)
    ui.update((state) => focusPanel(state, "profiles"))
    ui.press("j", "d", "d")
    await ui.settle()
    assert.ok(marked(ui, "inverse").some((text) => /^\[ .* \]$/.test(text)))
  })

  test("nothing changes where there are colours", async () => {
    const ui = openUiTest()
    await openDemo(ui)
    assert.deepEqual(marked(ui, "inverse"), [])
    assert.deepEqual(marked(ui, "underline"), [])
  })
})
