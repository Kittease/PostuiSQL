import assert from "node:assert/strict"
import { describe, test } from "node:test"
import type { Color, ColorDepth } from "tui"
import { fakeTerminal } from "../../test/helpers/fake-terminal.ts"
import { openUiTest, type UiTest } from "../../test/helpers/ui.ts"
import { notify, setTheme } from "./actions.ts"
import { terminalOptions } from "./app.ts"
import { colorDepth } from "./color-depth.ts"
import { openSample } from "./demo.ts"
import { openTerminal } from "./terminal.ts"
import { formatColor, themes } from "./theme.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/color-depth.test.ts
const asText = { serializers: [(value: string) => value] }

describe("the colours of the terminal", () => {
  for (const [name, env, platform, expected] of [
    [
      "Rex, iTerm2 and Terminal.app",
      { TERM: "xterm-256color", COLORTERM: "truecolor" },
      "darwin",
      "truecolor",
    ],
    ["a terminal with 256 colours", { TERM: "xterm-256color" }, "darwin", "256"],
    ["Ghostty through ssh", { TERM: "xterm-ghostty" }, "linux", "truecolor"],
    ["an old terminal", { TERM: "xterm" }, "linux", "16"],
    ["the console of Linux", { TERM: "linux" }, "linux", "16"],
    ["Windows Terminal", { WT_SESSION: "1" }, "win32", "truecolor"],
    ["a shell that sets TERM on Windows", { TERM: "xterm" }, "win32", "16"],
    ["NO_COLOR", { NO_COLOR: "1", COLORTERM: "truecolor" }, "darwin", "none"],
    ["NO_COLOR on Windows", { NO_COLOR: "1" }, "win32", "none"],
    ["an empty NO_COLOR", { NO_COLOR: "", COLORTERM: "truecolor" }, "darwin", "truecolor"],
  ] as const) {
    test(`${name}: ${expected}`, () => {
      assert.equal(colorDepth(env, platform, true), expected)
      assert.equal(colorDepth(env, platform, false), "none")
    })
  }
})

async function openDemo(ui: UiTest): Promise<void> {
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
}

/**
 * The texts of the screen after the colours they have, a line for each row. Without the last one,
 * the key hints: any feature that adds a key changes it.
 */
function painted({ terminal }: UiTest): string {
  const { columns, rows } = terminal.frame.rect
  const lines: string[] = []
  for (let y = 0; y < rows - 1; y++) {
    let line = ""
    let before = ""
    for (let x = 0; x < columns; x++) {
      const { fg, bg, text } = terminal.cell(x, y)
      // A space has no text to colour.
      const colors = text === " " && bg === "default" ? "" : `${formatColor(fg)}/${formatColor(bg)}`
      if (colors !== before && colors !== "") {
        line += `{${colors}}`
        before = colors
      }
      line += text
    }
    lines.push(line.trimEnd())
  }
  return lines.join("\n")
}

function colorsOn({ terminal }: UiTest): Set<Color> {
  const { columns, rows } = terminal.frame.rect
  const colors = new Set<Color>()
  for (let at = 0; at < columns * rows; at++) {
    const { fg, bg } = terminal.cell(at % columns, Math.floor(at / columns))
    colors.add(fg).add(bg)
  }
  return colors
}

const isOneOf16 = (color: Color) => color === "default" || (typeof color === "number" && color < 16)

describe("16 colours", () => {
  for (const [columns, rows] of [
    [80, 24],
    [160, 50],
  ] as const) {
    test(`ui.theme = terminal uses no other at ${columns}x${rows}`, async (t) => {
      const ui = openUiTest({ columns, rows })
      ui.press(":")
      ui.terminal.type("set ui.theme terminal")
      ui.press("enter")
      await openDemo(ui)
      ui.advance(60_000)
      ui.advance(60_000)
      assert.deepEqual(
        [...colorsOn(ui)].filter((color) => !isOneOf16(color)),
        [],
      )
      t.assert.snapshot(painted(ui), asText)
    })
  }

  test("a terminal without more gets that theme, unless another one is asked for", () => {
    const background = (colors: ColorDepth, theme?: "dark" | "light") =>
      openUiTest({ colors, ...(theme === undefined ? {} : { theme }) }).app.state.theme.background
    assert.equal(background("16"), themes.terminal.background)
    assert.equal(background("none"), themes.terminal.background)
    assert.equal(background("256"), themes.onedark_deep.background)
    assert.equal(background("16", "light"), themes.light.background)
  })
})

describe("what is written to the terminal", () => {
  /** The parameters of the sequences that change the style, in a frame with everything. */
  async function stylesWritten(colors: ColorDepth, theme?: "dark"): Promise<string[]> {
    const ui = openUiTest({ colors, ...(theme === undefined ? {} : { theme }) })
    await openDemo(ui)
    ui.update((state) => notify(state, "Something failed.", "error"))
    const { input, output, take } = fakeTerminal()
    output.columns = 80
    output.rows = 24
    const session = openTerminal(terminalOptions(ui.app, input, output, colors))
    await new Promise((resolve) => setImmediate(resolve))
    const written = take()
    session.stop()
    await session.done()
    // biome-ignore lint/suspicious/noControlCharactersInRegex: it reads what a terminal gets.
    return [...written.matchAll(/\x1b\[([\d;]*)m/g)].map(([, parameters = ""]) => parameters)
  }

  test("16 colours are written in the form that every terminal knows", async () => {
    for (const theme of [undefined, "dark"] as const) {
      const styles = await stylesWritten("16", theme)
      assert.ok(styles.some((style) => /;3[0-7]|;9[0-7]/.test(style)))
      assert.deepEqual(
        styles.filter((style) => /[34]8;/.test(style)),
        [],
      )
    }
  })

  test("no colour is written without colours, and the cursor is in reverse", async () => {
    const styles = await stylesWritten("none")
    assert.deepEqual(
      styles.filter((style) => !/^0?(;[1-9])*$/.test(style)),
      [],
    )
    assert.ok(styles.some((style) => style.split(";").includes("7")))
  })

  test("the exact colours of the theme are written when the terminal has them", async () => {
    assert.ok((await stylesWritten("truecolor")).some((style) => style.includes("48;2;84;176;253")))
  })
})

test(":theme still changes the theme with 16 colours", () => {
  const ui = openUiTest({ colors: "16" })
  ui.update((state) => setTheme(state, "dark"))
  assert.equal(ui.terminal.cell(0, 23).bg, themes.dark.background)
})
