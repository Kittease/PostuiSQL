import assert from "node:assert/strict"
import { test } from "node:test"
import type { Color } from "tui"
import { openUiTest, type UiTest } from "../../test/helpers/ui.ts"
import { type ThemeName, themeNames } from "../core/index.ts"
import { openSample } from "./demo.ts"
import { drawLogo, logoPixels } from "./logo.ts"
import { contrast, logoColors, mapColors, themes } from "./theme.ts"

const isBlock = (text: string) => /[▀▄█]/.test(text)

/** The colours of the pixels of the logo, two for each cell. */
function pixelsOf({ terminal }: UiTest, theme: ThemeName): Color[][] {
  const { background } = themes[theme]
  const { columns, rows } = terminal.frame.rect
  const pixels = Array.from({ length: rows * 2 }, (_, row) =>
    Array.from({ length: columns }, (_, column) => {
      const { text, fg, bg } = terminal.cell(column, row >> 1)
      const isInk = text === "█" || text === (row % 2 === 0 ? "▀" : "▄")
      return isInk ? fg : isBlock(text) ? bg : background
    }),
  )
  const isEmpty = (row: Color[]) => row.every((color) => color === background)
  const top = pixels.findIndex((row) => !isEmpty(row))
  const drawn = pixels.slice(top, top + logoPixels.length)
  assert.ok(pixels.slice(top + logoPixels.length).every(isEmpty), "Something is under the logo")
  const lefts = drawn.map((row) => row.findIndex((color) => color !== background))
  const left = Math.min(...lefts.filter((at) => at >= 0))
  return drawn.map((row) => row.slice(left, left + 12))
}

/** The colours the logo must have. */
function expectedPixels(theme: ThemeName): Color[][] {
  const { ears, head, eyes } = logoColors(themes[theme])
  const colors: Record<string, Color> = { e: ears, h: head, o: eyes }
  return logoPixels.map((row) => [...row].map((pixel) => colors[pixel] ?? themes[theme].background))
}

for (const [columns, rows] of [
  [60, 16],
  [80, 24],
  [160, 50],
] as const) {
  for (const theme of themeNames) {
    test(`the logo is where the rows will be, at ${columns}x${rows} in ${theme}`, async () => {
      const ui = openUiTest({ columns, rows, theme })
      await ui.settle()
      assert.deepEqual(pixelsOf(ui, theme), expectedPixels(theme))
      assert.doesNotMatch(ui.screen(), /The rows will appear here/)
    })
  }
}

test("the logo leaves its place to the rows", async () => {
  const ui = openUiTest()
  await ui.settle()
  assert.match(ui.screen(), /█/)
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  assert.doesNotMatch(ui.screen(), /[▀▄█]/)
})

test("the logo is half faded into the background, whatever the settings make it", () => {
  assert.deepEqual(logoColors(themes.dark), { ears: "#252e61", head: "#3a4585", eyes: "#88898d" })
  assert.deepEqual(logoColors(themes.light), { ears: "#9ba3d3", head: "#b0baf7", eyes: "#fdfeff" })
  const on = (background: Color) =>
    logoColors(
      mapColors(themes.dark, (token, color) => (token === "background" ? background : color)),
    )
  assert.equal(on("#000000").eyes, "#808080")
  // Only the terminal knows what these look like.
  assert.equal(on(235).eyes, "#ffffff")
  assert.equal(on("default").eyes, 15)
})

for (const name of themeNames.filter((other) => other !== "terminal")) {
  test(`the logo and its eyes can be seen in ${name}`, () => {
    const { background } = themes[name]
    const { ears, head, eyes } = logoColors(themes[name])
    for (const [what, one, other, least] of [
      ["the head on the background", head, background, 1.7],
      ["the ears on the background", ears, background, 1.25],
      ["the eyes on the head", eyes, head, 1.8],
      ["the ears beside the head", ears, head, 1.3],
    ] as const) {
      const ratio = contrast(one, other) ?? 0
      assert.ok(ratio >= least, `${what} is ${ratio.toFixed(2)}`)
    }
  })
}

test("nothing is drawn without room", () => {
  const { frame } = openUiTest().terminal
  for (const [columns, rows, isDrawn] of [
    [11, 5, false],
    [12, 4, false],
    [12, 5, true],
  ] as const) {
    const rect = { x: 0, y: 0, columns, rows }
    assert.equal(drawLogo({ frame, theme: themes.dark, rect }), isDrawn)
  }
})

test("a terminal that only has ASCII gets a sentence", async () => {
  const ui = openUiTest()
  await ui.settle()
  ui.press(":")
  ui.terminal.type("set ui.glyphs ascii")
  ui.press("enter")
  assert.match(ui.screen(), /\| The rows will appear here\./)
  assert.doesNotMatch(ui.screen(), /#/)
})

test("without colours, the eyes are holes in the head", async () => {
  const ui = openUiTest({ colors: "none" })
  await ui.settle()
  assert.ok(ui.terminal.find("▄██▄▄▄▀"), ui.screen())
})
