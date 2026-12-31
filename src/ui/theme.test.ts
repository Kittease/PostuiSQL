import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { sep } from "node:path"
import { describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import type { Color } from "tui"
import { openUiTest, type UiTest } from "../../test/helpers/ui.ts"
import { type ThemeName, themeNames } from "../core/index.ts"
import { focusPanel, notify, openObject, setTheme } from "./actions.ts"
import { put } from "./draw.ts"
import { type AppState, mainPanels, type PanelId, sidebarPanels } from "./state.ts"
import { colorsOf, contrast as contrastOf, cursorTheme, type Theme, themes } from "./theme.ts"

/** The shell with everything it can paint: tabs, the read-only badge and a notification. */
function showEverything(state: AppState): void {
  state.profile = state.profiles.items[2] ?? null
  openObject(state, { kind: "table", relation: { schema: "public", name: "orders" } })
  focusPanel(state, "results")
  notify(state, "Nothing is written until you apply.", "warning")
}

async function openShell(theme: ThemeName, columns = 80, rows = 24): Promise<UiTest> {
  const ui = openUiTest({ theme, columns, rows })
  await ui.settle()
  ui.update(showEverything)
  return ui
}

function cellsOf({ terminal }: UiTest) {
  const { columns, rows } = terminal.frame.rect
  return Array.from({ length: columns * rows }, (_, index) =>
    terminal.cell(index % columns, Math.floor(index / columns)),
  )
}

for (const name of themeNames) {
  const theme = themes[name]
  for (const [columns, rows] of [
    [80, 24],
    [160, 50],
  ] as const) {
    describe(`${name} at ${columns}x${rows}`, () => {
      test("what is painted differs from every cell around it", async () => {
        const ui = await openShell(name, columns, rows)
        for (const [label, color] of [
          [" Results ", theme.focus],
          [" NORMAL ", theme.focus],
          [" READ-ONLY ", theme.warning],
        ] as const) {
          const at = ui.terminal.find(label)
          assert.ok(at, `${label} is not on the screen`)
          const end = at.x + label.length
          for (let x = at.x; x < end; x++) {
            assert.equal(ui.terminal.cell(x, at.y).bg, color, label)
            for (const y of [at.y - 1, at.y + 1].filter((row) => row >= 0)) {
              assert.notEqual(ui.terminal.cell(x, y).bg, color, `${label} and row ${y}`)
            }
          }
          for (const x of [at.x - 1, end]) {
            assert.notEqual(ui.terminal.cell(x, at.y).bg, color, `${label} and column ${x}`)
          }
        }
      })

      test("a border separates the panels, in a colour that differs from both sides", async () => {
        const ui = await openShell(name, columns, rows)
        const order: readonly PanelId[] = [...sidebarPanels, ...mainPanels]
        for (const focused of order) {
          ui.update((state) => focusPanel(state, focused))
          const borders = cellsOf(ui).filter((cell) => /[╭╮╰╯│─]/.test(cell.text))
          assert.ok(borders.length > 2 * (columns + rows))
          const colors = new Set(borders.map((cell) => cell.fg))
          assert.deepEqual(colors, new Set([theme.border, theme.focus]))
          assert.deepEqual(new Set(borders.map((cell) => cell.bg)), new Set([theme.background]))
          assert.ok(!colors.has(theme.background))
        }
      })

      test("no text has the colour of its background", async () => {
        const cells = cellsOf(await openShell(name, columns, rows))
        for (const cell of cells.filter(({ text }) => text.trim() !== "")) {
          assert.ok(cell.fg !== cell.bg || cell.fg === "default", JSON.stringify(cell))
        }
      })
    })
  }
}

test("every theme has its name in the settings", () => {
  assert.deepEqual(Object.keys(themes), themeNames)
})

/** The surfaces that can touch each other. */
function surfacesOf(theme: Theme): Color[] {
  const { background, overlay, currentRow, selection, cursor, focus, match } = theme
  return [background, overlay, currentRow, selection, cursor, focus, match]
}

test("every surface of a theme with its own colours differs from the others", () => {
  for (const name of themeNames.filter((other) => other !== "terminal")) {
    const surfaces = surfacesOf(themes[name])
    assert.equal(new Set(surfaces).size, surfaces.length, name)
  }
})

test("the terminal theme only uses the 16 colours, and leaves the background alone", async () => {
  const { background, overlay, currentRow, selection, cursor, focus, match } = themes.terminal
  assert.deepEqual([background, overlay, currentRow], ["default", "default", "default"])
  assert.equal(new Set([background, selection, cursor, focus, match]).size, 5)
  const { syntax, series, ...colors } = themes.terminal
  for (const color of [...Object.values(colors), ...series, ...Object.values(syntax)]) {
    assert.ok(color === "default" || (typeof color === "number" && color < 16), String(color))
  }
  const ui = await openShell("terminal")
  const { columns, rows } = ui.terminal.frame.rect
  assert.equal(ui.terminal.cell(columns - 1, rows - 1).bg, "default")
})

/** The contrast of two `#rrggbb` colours. */
function contrast(one: Color, other: Color): number {
  const ratio = contrastOf(one, other)
  assert.ok(ratio !== null, `${one} on ${other}`)
  return ratio
}

test("text is readable on every surface of the dark and light themes", () => {
  for (const name of ["dark", "light"] as const) {
    const theme = themes[name]
    const { text, onCursor, onAccent, cursor, focus, muted, match, syntax } = theme
    const { success, warning, error, added, changed, removed } = theme
    const status = { success, warning, error, added, changed, removed }
    for (const surface of ["background", "overlay", "currentRow", "selection"] as const) {
      const ratio = contrast(text, theme[surface])
      assert.ok(ratio >= 7, `${name}: text on ${surface} is ${ratio.toFixed(1)}`)
      for (const [token, color] of Object.entries({ focus, ...status, ...syntax, muted })) {
        // Selected text can lose its colours; `muted` is kept weak by the approved palette.
        const least = surface === "selection" || color === muted ? 2.4 : 4.5
        const found = contrast(color, theme[surface])
        assert.ok(found >= least, `${name}: ${token} on ${surface} is ${found.toFixed(1)}`)
      }
    }
    assert.ok(contrast(onCursor, cursor) >= 4.5, `${name}: onCursor`)
    for (const [token, color] of Object.entries({ focus, match, ...status, muted })) {
      const least = color === muted ? 3 : 4.5
      const ratio = contrast(onAccent, color)
      assert.ok(ratio >= least, `${name}: onAccent on ${token} is ${ratio.toFixed(1)}`)
    }
  }
})

/** `lua/onedark/palette.lua` of onedark.nvim at commit b011f0eb, without the shades of a diff. */
const oneDarkPalettes = {
  onedark_deep: `
    black #0c0e15 bg0 #1a212e bg1 #21283b bg2 #283347 bg3 #2a324a bg_d #141b24 bg_blue #54b0fd
    bg_yellow #f2cc81 fg #93a4c3 purple #c75ae8 green #8bcd5b orange #dd9046 blue #41a7fc
    yellow #efbd5d cyan #34bfd0 red #f65866 grey #455574 light_grey #6c7d9c dark_cyan #1b6a73
    dark_red #992525 dark_yellow #8f610d dark_purple #862aa1`,
  onedark_light: `
    black #101012 bg0 #fafafa bg1 #f0f0f0 bg2 #e6e6e6 bg3 #dcdcdc bg_d #c9c9c9 bg_blue #68aee8
    bg_yellow #e2c792 fg #383a42 purple #a626a4 green #50a14f orange #c18401 blue #4078f2
    yellow #986801 cyan #0184bc red #e45649 grey #a0a1a7 light_grey #818387 dark_cyan #2b5d63
    dark_red #833b3b dark_yellow #7c5c20 dark_purple #79428a`,
} as const

/**
 * The least contrasts of the onedark themes, as high as their palettes allow: on each surface, that
 * of plain text, of the other colours, and of `muted`, which comments share.
 */
const oneDarkFloors = {
  onedark_deep: {
    surfaces: {
      background: [6.4, 4.6, 3.8],
      overlay: [6.8, 4.9, 4.1],
      currentRow: [5.8, 4.2, 3.5],
      selection: [5, 3.6, 3],
    },
    onCursor: 8.2,
    onAccent: 4.6,
  },
  onedark_light: {
    surfaces: {
      background: [10.8, 3, 3.6],
      overlay: [9.9, 2.8, 3.3],
      currentRow: [9, 2.5, 3],
      selection: [8.2, 2.3, 2.7],
    },
    onCursor: 7.9,
    onAccent: 3.9,
  },
} as const

for (const name of ["onedark_deep", "onedark_light"] as const) {
  const theme = themes[name]

  test(`every colour of ${name} is in the palette of onedark.nvim`, () => {
    const palette = oneDarkPalettes[name].match(/#[0-9a-f]{6}/g) ?? []
    assert.equal(palette.length, 22)
    for (const [token, color] of colorsOf(theme)) {
      assert.ok(palette.includes(String(color)), `${token} is ${color}`)
    }
  })

  test(`text of ${name} is as readable as its palette allows`, () => {
    const { text, onCursor, onAccent, cursor, focus, muted, match, syntax } = theme
    const { success, warning, error, added, changed, removed } = theme
    const colored = { focus, success, warning, error, added, changed, removed }
    const floors = oneDarkFloors[name]
    for (const surface of ["background", "overlay", "currentRow", "selection"] as const) {
      const [plain, others, weak] = floors.surfaces[surface]
      for (const [token, color] of Object.entries({ text, muted, ...colored, ...syntax })) {
        const least = color === text ? plain : color === muted ? weak : others
        const found = contrast(color, theme[surface])
        assert.ok(found >= least, `${token} on ${surface} is ${found.toFixed(2)}`)
      }
    }
    assert.ok(contrast(onCursor, cursor) >= floors.onCursor, "onCursor")
    for (const [token, color] of Object.entries({ ...colored, match, muted })) {
      const found = contrast(onAccent, color)
      assert.ok(found >= floors.onAccent, `onAccent on ${token} is ${found.toFixed(2)}`)
    }
  })
}

test("a status under the cursor can be read, in its own colour where possible", () => {
  for (const name of themeNames.filter((other) => other !== "terminal")) {
    const theme = cursorTheme(themes[name])
    const { success, warning, error, added, changed, removed } = theme
    for (const color of [success, warning, error, added, changed, removed]) {
      assert.ok(contrast(color, theme.background) >= 1.5, `${name}: ${color}`)
    }
  }
  const { dark, terminal } = themes
  assert.equal(cursorTheme(dark).error, dark.error)
  assert.equal(cursorTheme(terminal).error, terminal.error)
  assert.equal(cursorTheme(themes.onedark_deep).changed, themes.onedark_deep.onCursor)
})

test("the series of a chart have as many distinct colours in every theme", () => {
  for (const name of themeNames) {
    const { series, background } = themes[name]
    assert.equal(series.length, 6, name)
    assert.equal(new Set([...series, background]).size, 7, name)
    for (const color of name === "terminal" ? [] : series) {
      const ratio = contrast(color, background)
      assert.ok(ratio >= 3, `${name}: ${color} on the background is ${ratio.toFixed(1)}`)
    }
  }
})

describe("switching theme while the app runs", () => {
  for (const from of themeNames) {
    for (const to of themeNames.filter((name) => name !== from)) {
      test(`${from} to ${to} redraws every cell as if it had started there`, async () => {
        const ui = await openShell(from)
        const before = cellsOf(ui)
        const text = ui.screen()
        ui.update((state) => setTheme(state, to))
        const after = cellsOf(ui)
        assert.deepEqual(after, cellsOf(await openShell(to)))
        assert.equal(ui.screen(), text)
        for (const [index, cell] of after.entries()) {
          const old = before[index]
          assert.notDeepEqual([cell.fg, cell.bg], [old?.fg, old?.bg], `cell ${index}`)
        }
      })
    }
  }

  test("the components of tui follow", async () => {
    const ui = await openShell("dark")
    ui.update((state) => setTheme(state, "light"))
    const { highlight, surface } = ui.terminal.frame.theme
    const { cursor, onCursor, text, overlay } = themes.light
    assert.deepEqual(highlight, { fg: onCursor, bg: cursor })
    assert.deepEqual(surface, { fg: text, bg: overlay })
  })
})

test("text in the colour of its background is drawn as plain text", () => {
  const ui = openUiTest({ theme: "terminal" })
  const { frame } = ui.terminal
  const theme = themes.terminal
  const area = { frame, theme, rect: frame.rect }
  put(area, 0, 0, "a", { fg: theme.muted, bg: theme.selection, italic: true })
  put(area, 1, 0, "b", { fg: theme.added, bg: theme.selection })
  const [plain, added] = [ui.terminal.cell(0, 0), ui.terminal.cell(1, 0)]
  assert.deepEqual([plain.fg, plain.bg, plain.italic], [theme.text, theme.selection, true])
  assert.deepEqual([added.fg, added.bg], [theme.added, theme.selection])
})

/** Finds colours written in a source file: hex, palette indexes, `default` and escape codes. */
function colorLiterals(source: string): string[] {
  const patterns = [
    /["'`]#[0-9a-f]{3,8}["'`]/gi,
    // The value of `fg` and `bg`, alone or as a branch of a condition.
    /\b(?:fg|bg)\s*[:=](?:[^,;{}]*[?:])?\s*(?:\d+\b|["'`]\w)[^,;}\n]*/g,
    /:\s*Color(?:\[\])?\s*=\s*\[?\s*(?:\d|["'`])[^\n]*/g,
    /\bstyles\.(?:rgb|colors)\([^\n]*/g,
    /\\(?:x1b|u001b|u\{1b\}|e)\[[\d;]*m/gi,
    /\b(?:defaultTheme|classicTheme)\b/g,
  ]
  return patterns.flatMap((pattern) => source.match(pattern) ?? [])
}

describe("colour literals", () => {
  test("are only in the theme module", () => {
    const root = fileURLToPath(new URL(".", import.meta.url))
    const files = globSync("**/*.ts", { cwd: root })
      .map((file) => file.split(sep).join("/"))
      .filter((file) => file !== "theme.ts" && !file.endsWith(".test.ts"))
    assert.ok(files.length > 25)
    const found = files.flatMap((file) =>
      colorLiterals(readFileSync(`${root}/${file}`, "utf8")).map((text) => `${file}: ${text}`),
    )
    assert.deepEqual(found, [], "Use a token of src/ui/theme.ts instead.")
  })

  test("are recognised however they are written", () => {
    for (const source of [
      `const accent = "#5b9cf5"`,
      `put(area, 0, 0, "x", { fg: 3 })`,
      `paint(frame, rect, { bg: "default" })`,
      `{ bold: true, fg: focused ? theme.focus : 8 }`,
      `{ fg: focused ? 6 : theme.muted }`,
      `const color: Color = 12`,
      `const cycle: Color[] = [1, 2]`,
      `frame.styles.rgb(0xffffff, 0)`,
      `write("\\x1b[31mred")`,
      `import { defaultTheme } from "tui"`,
    ]) {
      assert.equal(colorLiterals(source).length, 1, source)
    }
    for (const source of [
      `{ fg: theme.muted, bg: theme.background }`,
      `{ fg: level === "info" ? theme.muted : theme[level] }`,
      `{ fg: theme.series[0] }`,
      `put(area, 2, 0, "# 12", { fg: theme.text, bold: true })`,
      `const { fg = theme.text, bg = theme.background } = style`,
    ]) {
      assert.deepEqual(colorLiterals(source), [], source)
    }
  })
})
