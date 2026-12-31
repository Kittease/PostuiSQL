import assert from "node:assert/strict"
import { test } from "node:test"
import type { Color } from "tui"
import { type ThemeName, themeNames } from "../core/index.ts"
import { colorsOf, contrast as contrastOf, themes } from "./theme.ts"

/** A colour between two of a palette, for a surface that the palette has no shade for. */
interface Mix {
  readonly from: string
  readonly to: string
  readonly share: number
}

/** The least contrasts on a surface: of plain text, of the other colours, and of `muted`. */
type Floors = readonly [plain: number, others: number, weak: number]

interface Source {
  /** The colours of the project, copied from the file that `palette-themes.ts` names. */
  readonly palette: string
  /** The tokens that are not in the palette, by their names in `[theme]`. */
  readonly mixes: Readonly<Record<string, Mix>>
  readonly surfaces: Readonly<Record<"background" | "overlay" | "currentRow" | "selection", Floors>>
  readonly onCursor: number
  readonly onAccent: number
  /** Of the colours of a chart on the background. */
  readonly series: number
}

/** The palettes, and the contrasts that our themes reach with them. */
const sources: Readonly<Partial<Record<ThemeName, Source>>> = {
  onedark_deep: {
    palette: `
    black #0c0e15 bg0 #1a212e bg1 #21283b bg2 #283347 bg3 #2a324a bg_d #141b24 bg_blue #54b0fd
    bg_yellow #f2cc81 fg #93a4c3 purple #c75ae8 green #8bcd5b orange #dd9046 blue #41a7fc
    yellow #efbd5d cyan #34bfd0 red #f65866 grey #455574 light_grey #6c7d9c dark_cyan #1b6a73
    dark_red #992525 dark_yellow #8f610d dark_purple #862aa1`,
    mixes: {},
    surfaces: {
      background: [6.4, 4.6, 3.8],
      overlay: [6.8, 4.9, 4.1],
      currentRow: [5.8, 4.2, 3.5],
      selection: [5, 3.6, 3],
    },
    onCursor: 8.2,
    onAccent: 4.6,
    series: 4.6,
  },
  onedark_light: {
    palette: `
    black #101012 bg0 #fafafa bg1 #f0f0f0 bg2 #e6e6e6 bg3 #dcdcdc bg_d #c9c9c9 bg_blue #68aee8
    bg_yellow #e2c792 fg #383a42 purple #a626a4 green #50a14f orange #c18401 blue #4078f2
    yellow #986801 cyan #0184bc red #e45649 grey #a0a1a7 light_grey #818387 dark_cyan #2b5d63
    dark_red #833b3b dark_yellow #7c5c20 dark_purple #79428a`,
    mixes: {},
    surfaces: {
      background: [10.8, 3, 3.6],
      overlay: [9.9, 2.8, 3.3],
      currentRow: [9, 2.5, 3],
      selection: [8.2, 2.3, 2.7],
    },
    onCursor: 7.9,
    onAccent: 3.9,
    series: 3,
  },
  catppuccin_latte: {
    palette: `
    rosewater #dc8a78 flamingo #dd7878 pink #ea76cb mauve #8839ef red #d20f39 maroon #e64553
    peach #fe640b yellow #df8e1d green #40a02b teal #179299 sky #04a5e5 sapphire #209fb5
    blue #1e66f5 lavender #7287fd text #4c4f69 subtext1 #5c5f77 subtext0 #6c6f85 overlay2 #7c7f93
    overlay1 #8c8fa1 overlay0 #9ca0b0 surface2 #acb0be surface1 #bcc0cc surface0 #ccd0da
    base #eff1f5 mantle #e6e9ef crust #dce0e8`,
    mixes: {},
    surfaces: {
      background: [7, 2.6, 4.3],
      overlay: [6.5, 2.4, 4],
      currentRow: [6, 2.2, 3.7],
      selection: [5.1, 1.9, 3.2],
    },
    onCursor: 4.3,
    onAccent: 2.6,
    series: 2.6,
  },
  catppuccin_mocha: {
    palette: `
    rosewater #f5e0dc flamingo #f2cdcd pink #f5c2e7 mauve #cba6f7 red #f38ba8 maroon #eba0ac
    peach #fab387 yellow #f9e2af green #a6e3a1 teal #94e2d5 sky #89dceb sapphire #74c7ec
    blue #89b4fa lavender #b4befe text #cdd6f4 subtext1 #bac2de subtext0 #a6adc8 overlay2 #9399b2
    overlay1 #7f849c overlay0 #6c7086 surface2 #585b70 surface1 #45475a surface0 #313244
    base #1e1e2e mantle #181825 crust #11111b`,
    mixes: {},
    surfaces: {
      background: [11.3, 7, 5.8],
      overlay: [12.1, 7.5, 6.2],
      currentRow: [8.6, 5.4, 4.4],
      selection: [6.3, 3.9, 3.2],
    },
    onCursor: 8.9,
    onAccent: 6.6,
    series: 7,
  },
  dracula: {
    palette: `
    background #282a36 current_line #44475a selection #44475a foreground #f8f8f2 comment #6272a4
    cyan #8be9fd green #50fa7b orange #ffb86c pink #ff79c6 purple #bd93f9 red #ff5555
    yellow #f1fa8c`,
    mixes: {
      overlay: { from: "#282a36", to: "#44475a", share: 0.25 },
      current_row: { from: "#282a36", to: "#44475a", share: 0.5 },
    },
    surfaces: {
      background: [13.3, 4.5, 3],
      overlay: [12, 4, 2.7],
      currentRow: [10.7, 3.6, 2.4],
      selection: [8.5, 2.9, 1.9],
    },
    onCursor: 10.2,
    onAccent: 3,
    series: 4.5,
  },
  gruvbox_dark: {
    palette: `
    dark0_hard #1d2021 dark0 #282828 dark0_soft #32302f dark1 #3c3836 dark2 #504945 dark3 #665c54
    dark4 #7c6f64 gray_245 #928374 light0_hard #f9f5d7 light0 #fbf1c7 light1 #ebdbb2
    light2 #d5c4a1 light3 #bdae93 light4 #a89984 bright_red #fb4934 bright_green #b8bb26
    bright_yellow #fabd2f bright_blue #83a598 bright_purple #d3869b bright_aqua #8ec07c
    bright_orange #fe8019 neutral_red #cc241d neutral_green #98971a neutral_yellow #d79921
    neutral_blue #458588 neutral_purple #b16286 neutral_aqua #689d6a neutral_orange #d65d0e`,
    mixes: {},
    surfaces: {
      background: [10.7, 4.2, 5.3],
      overlay: [11.9, 4.7, 5.8],
      currentRow: [8.4, 3.3, 4.1],
      selection: [6.4, 2.5, 3.1],
    },
    onCursor: 6,
    onAccent: 4.7,
    series: 3.4,
  },
  gruvbox_light: {
    palette: `
    dark0_hard #1d2021 dark0 #282828 dark1 #3c3836 dark2 #504945 dark3 #665c54 dark4 #7c6f64
    gray_245 #928374 light0_hard #f9f5d7 light0 #fbf1c7 light0_soft #f2e5bc light1 #ebdbb2
    light2 #d5c4a1 light3 #bdae93 light4 #a89984 neutral_red #cc241d neutral_green #98971a
    neutral_yellow #d79921 neutral_blue #458588 neutral_purple #b16286 neutral_aqua #689d6a
    neutral_orange #d65d0e faded_red #9d0006 faded_green #79740e faded_yellow #b57614
    faded_blue #076678 faded_purple #8f3f71 faded_aqua #427b58 faded_orange #af3a03`,
    mixes: {},
    surfaces: {
      background: [10.2, 3.3, 4.2],
      overlay: [9.2, 3, 3.8],
      currentRow: [8.4, 2.7, 3.5],
      selection: [6.7, 2.1, 2.8],
    },
    onCursor: 5.9,
    onAccent: 3.4,
    series: 3.3,
  },
  nord: {
    palette: `
    nord0 #2e3440 nord1 #3b4252 nord2 #434c5e nord3 #4c566a nord4 #d8dee9 nord5 #e5e9f0
    nord6 #eceff4 nord7 #8fbcbb nord8 #88c0d0 nord9 #81a1c1 nord10 #5e81ac nord11 #bf616a
    nord12 #d08770 nord13 #ebcb8b nord14 #a3be8c nord15 #b48ead`,
    mixes: {
      overlay: { from: "#2e3440", to: "#3b4252", share: 0.5 },
    },
    surfaces: {
      background: [10.8, 3, 4.6],
      overlay: [9.7, 2.7, 4.1],
      currentRow: [8.7, 2.4, 3.7],
      selection: [7.4, 2.1, 3.2],
    },
    onCursor: 5.9,
    onAccent: 3,
    series: 3,
  },
  rose_pine: {
    palette: `
    base #191724 surface #1f1d2e overlay #26233a muted #6e6a86 subtle #908caa text #e0def4
    love #eb6f92 gold #f6c177 rose #ebbcba pine #31748f foam #9ccfd8 iris #c4a7e7`,
    mixes: {
      selection: { from: "#26233a", to: "#6e6a86", share: 0.35 },
    },
    surfaces: {
      background: [13.3, 3.3, 5.4],
      overlay: [11.5, 2.9, 4.7],
      currentRow: [12.5, 3.1, 5.1],
      selection: [8, 2, 3.2],
    },
    onCursor: 10.4,
    onAccent: 5.4,
    series: 3.3,
  },
  solarized_dark: {
    palette: `
    base03 #002b36 base02 #073642 base01 #586e75 base00 #657b83 base0 #839496 base1 #93a1a1
    base2 #eee8d5 base3 #fdf6e3 yellow #b58900 orange #cb4b16 red #dc322f magenta #d33682
    violet #6c71c4 blue #268bd2 cyan #2aa198 green #859900`,
    mixes: {
      overlay: { from: "#002b36", to: "#073642", share: 0.5 },
      selection: { from: "#073642", to: "#586e75", share: 0.2 },
    },
    surfaces: {
      background: [5.6, 3.2, 3.3],
      overlay: [5.2, 3, 3.1],
      currentRow: [4.8, 2.8, 2.9],
      selection: [4.1, 2.3, 2.4],
    },
    onCursor: 4.7,
    onAccent: 3.2,
    series: 3.2,
  },
  solarized_light: {
    palette: `
    base03 #002b36 base02 #073642 base01 #586e75 base00 #657b83 base0 #839496 base1 #93a1a1
    base2 #eee8d5 base3 #fdf6e3 yellow #b58900 orange #cb4b16 red #dc322f magenta #d33682
    violet #6c71c4 blue #268bd2 cyan #2aa198 green #859900`,
    mixes: {
      overlay: { from: "#fdf6e3", to: "#eee8d5", share: 0.5 },
      selection: { from: "#eee8d5", to: "#93a1a1", share: 0.2 },
    },
    surfaces: {
      background: [4.9, 2.9, 4.1],
      overlay: [4.6, 2.7, 3.8],
      currentRow: [4.3, 2.5, 3.6],
      selection: [3.8, 2.2, 3.1],
    },
    onCursor: 4.7,
    onAccent: 3.2,
    series: 2.9,
  },
  tokyo_night: {
    palette: `
    bg #1a1b26 bg_dark #16161e bg_dark1 #0c0e14 bg_highlight #292e42 blue #7aa2f7 blue0 #3d59a1
    blue1 #2ac3de blue2 #0db9d7 blue5 #89ddff blue6 #b4f9f8 blue7 #394b70 comment #565f89
    cyan #7dcfff dark3 #545c7e dark5 #737aa2 fg #c0caf5 fg_dark #a9b1d6 fg_gutter #3b4261
    green #9ece6a green1 #73daca green2 #41a6b5 magenta #bb9af7 magenta2 #ff007c orange #ff9e64
    purple #9d7cd8 red #f7768e red1 #db4b4b teal #1abc9c terminal_black #414868 yellow #e0af68`,
    mixes: {},
    surfaces: {
      background: [10.5, 6.4, 4],
      overlay: [11.1, 6.7, 4.3],
      currentRow: [8.3, 5, 3.2],
      selection: [6, 3.7, 2.3],
    },
    onCursor: 7.6,
    onAccent: 4.6,
    series: 4.1,
  },
}

function contrast(one: Color, other: Color): number {
  const ratio = contrastOf(one, other)
  assert.ok(ratio !== null, `${one} on ${other}`)
  return ratio
}

function mixed({ from, to, share }: Mix): string {
  const channels = [1, 3, 5].map((at) => {
    const [start, end] = [from, to].map((color) => Number.parseInt(color.slice(at, at + 2), 16))
    const value = Math.round((start ?? 0) + ((end ?? 0) - (start ?? 0)) * share)
    return value.toString(16).padStart(2, "0")
  })
  return `#${channels.join("")}`
}

test("every theme but our own three has its palette here", () => {
  const own = ["dark", "light", "terminal"]
  assert.deepEqual(
    Object.keys(sources),
    themeNames.filter((name) => !own.includes(name)),
  )
})

for (const name of themeNames) {
  const source = sources[name]
  if (source === undefined) {
    continue
  }
  const theme = themes[name]

  test(`every colour of ${name} is in its palette, or a mix of two of its colours`, () => {
    const palette: readonly string[] = source.palette.match(/#[0-9a-f]{6}/g) ?? []
    assert.ok(palette.length >= 12)
    for (const { from, to } of Object.values(source.mixes)) {
      assert.ok(palette.includes(from) && palette.includes(to), `${from} and ${to}`)
    }
    for (const [token, color] of colorsOf(theme)) {
      const mix = source.mixes[token]
      const allowed = mix === undefined ? palette : [mixed(mix)]
      assert.ok(allowed.includes(String(color)), `${token} is ${color}`)
    }
  })

  test(`text of ${name} is as readable as its palette allows`, () => {
    const { text, onCursor, onAccent, cursor, focus, muted, match, syntax } = theme
    const { success, warning, error, added, changed, removed } = theme
    const colored = { focus, success, warning, error, added, changed, removed }
    for (const surface of ["background", "overlay", "currentRow", "selection"] as const) {
      const [plain, others, weak] = source.surfaces[surface]
      for (const [token, color] of Object.entries({ text, muted, ...colored, ...syntax })) {
        const least = color === text ? plain : color === muted ? weak : others
        const found = contrast(color, theme[surface])
        assert.ok(found >= least, `${token} on ${surface} is ${found.toFixed(2)}`)
      }
    }
    assert.ok(contrast(onCursor, cursor) >= source.onCursor, "onCursor")
    for (const [token, color] of Object.entries({ ...colored, match, muted })) {
      const found = contrast(onAccent, color)
      assert.ok(found >= source.onAccent, `onAccent on ${token} is ${found.toFixed(2)}`)
    }
    for (const color of theme.series) {
      const found = contrast(color, theme.background)
      assert.ok(found >= source.series, `${color} of a chart is ${found.toFixed(2)}`)
    }
  })
}
