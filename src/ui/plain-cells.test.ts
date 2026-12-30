import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { openUiTest, type UiTest } from "../../test/helpers/ui.ts"
import { showTab } from "./actions.ts"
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
