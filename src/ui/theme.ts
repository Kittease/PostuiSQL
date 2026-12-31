// The only module of `src/ui` that names colours: `theme.test.ts` refuses them anywhere else.
import type { Color, Theme as ComponentTheme } from "tui"
import type { ThemeName } from "../core/index.ts"

/** The colours of SQL text. What has no token here is drawn as `text`. */
export interface SyntaxColors {
  readonly keyword: Color
  readonly string: Color
  readonly number: Color
  readonly comment: Color
  /** The name of a function that is called. */
  readonly function: Color
  /** `:name` and `$1`. */
  readonly parameter: Color
}

/** The colours of the interface, named by what they mean. */
export interface Theme {
  /** What the whole screen is painted with. */
  readonly background: Color
  /** What dialogs, help and the cell being edited are painted with. Dialogs also have a border. */
  readonly overlay: Color
  /** The line of the cursor, in the editor and in the grid. */
  readonly currentRow: Color
  /** Selected text and rows, and the current item of a list without the focus. */
  readonly selection: Color
  /** The cell or the list item under the cursor, in the panel with the focus. */
  readonly cursor: Color
  /** Text written on `cursor`. */
  readonly onCursor: Color

  readonly text: Color
  /** Secondary text: hints, counts, NULL, titles of panels without the focus. */
  readonly muted: Color
  /** What can be missed: line numbers, empty boxes, the empty part of a bar. */
  readonly faint: Color
  /** The border of a panel without the focus. */
  readonly border: Color
  /** The panel with the focus, and what is active in it. */
  readonly focus: Color
  /** Text written on `focus`, `muted`, `match` or a status colour. */
  readonly onAccent: Color
  /** The background of text found by a search. */
  readonly match: Color

  readonly success: Color
  readonly warning: Color
  readonly error: Color
  /** A row waiting to be inserted. */
  readonly added: Color
  /** A value waiting to be updated. */
  readonly changed: Color
  /** A row waiting to be deleted. */
  readonly removed: Color

  /**
   * The series of a chart, the first one first. Neighbours can be told apart by colour-blind
   * readers. `seriesColor` starts again from the first when a chart has more series.
   */
  readonly series: readonly Color[]

  readonly syntax: SyntaxColors
}

/** The palette of the approved prototype. */
export const darkTheme: Theme = {
  background: "#10121a",
  overlay: "#1b1f2e",
  currentRow: "#181c29",
  selection: "#2a3553",
  cursor: "#3b6fc4",
  onCursor: "#ffffff",
  text: "#c5c9d6",
  muted: "#6c7189",
  faint: "#3d4259",
  border: "#343950",
  focus: "#5b9cf5",
  onAccent: "#10121a",
  match: "#e3b65c",
  success: "#86c97f",
  warning: "#e3b65c",
  error: "#e56b78",
  added: "#86c97f",
  changed: "#e3b65c",
  removed: "#e56b78",
  series: ["#5b9cf5", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23"],
  syntax: {
    keyword: "#b592f2",
    string: "#86c97f",
    number: "#e3b65c",
    comment: "#6c7189",
    function: "#6cc5ba",
    parameter: "#5b9cf5",
  },
}

/** The dark theme's hues on a light background, darkened to stay readable. */
export const lightTheme: Theme = {
  background: "#fbfcfe",
  overlay: "#e8ecf5",
  currentRow: "#f0f3f9",
  selection: "#ccdaf5",
  cursor: "#2f62b8",
  onCursor: "#ffffff",
  text: "#2a2f3f",
  muted: "#656b82",
  faint: "#b0b6c8",
  border: "#c0c6d8",
  focus: "#1f63c4",
  onAccent: "#ffffff",
  match: "#8a5c00",
  success: "#2b7530",
  warning: "#8a5c00",
  error: "#bd2c3e",
  added: "#2b7530",
  changed: "#8a5c00",
  removed: "#bd2c3e",
  series: ["#1f63c4", "#d9591a", "#00917a", "#b07a00", "#d1558c", "#1f7a2b"],
  syntax: {
    keyword: "#7a3fc4",
    string: "#2b7530",
    number: "#8a5c00",
    comment: "#656b82",
    function: "#0d6e63",
    parameter: "#1f63c4",
  },
}

/** The colours of a style of onedark.nvim that the interface uses, by their names there. */
interface OneDarkPalette {
  readonly black: Color
  readonly bg0: Color
  readonly bg1: Color
  readonly bg2: Color
  readonly bg3: Color
  readonly bgD: Color
  readonly bgBlue: Color
  readonly bgYellow: Color
  readonly fg: Color
  readonly purple: Color
  readonly green: Color
  readonly orange: Color
  readonly blue: Color
  readonly yellow: Color
  readonly cyan: Color
  readonly red: Color
  readonly grey: Color
  readonly lightGrey: Color
}

// The two palettes below are the styles `deep` and `light` of `lua/onedark/palette.lua` in
// onedark.nvim, at commit b011f0eb58f2ffb2d84dc10017e28f3adf6db5a3:
// https://github.com/navarasu/onedark.nvim, MIT License, Copyright (c) 2021 Navarasu.

const deepPalette: OneDarkPalette = {
  black: "#0c0e15",
  bg0: "#1a212e",
  bg1: "#21283b",
  bg2: "#283347",
  bg3: "#2a324a",
  bgD: "#141b24",
  bgBlue: "#54b0fd",
  bgYellow: "#f2cc81",
  fg: "#93a4c3",
  purple: "#c75ae8",
  green: "#8bcd5b",
  orange: "#dd9046",
  blue: "#41a7fc",
  yellow: "#efbd5d",
  cyan: "#34bfd0",
  red: "#f65866",
  grey: "#455574",
  lightGrey: "#6c7d9c",
}

const lightPalette: OneDarkPalette = {
  black: "#101012",
  bg0: "#fafafa",
  bg1: "#f0f0f0",
  bg2: "#e6e6e6",
  bg3: "#dcdcdc",
  bgD: "#c9c9c9",
  bgBlue: "#68aee8",
  bgYellow: "#e2c792",
  fg: "#383a42",
  purple: "#a626a4",
  green: "#50a14f",
  orange: "#c18401",
  blue: "#4078f2",
  yellow: "#986801",
  cyan: "#0184bc",
  red: "#e45649",
  grey: "#a0a1a7",
  lightGrey: "#818387",
}

/**
 * Gives the colours of onedark.nvim the roles they have in its `lua/onedark/highlights.lua`. There,
 * the current line and the floating windows share `bg1`. Here they can touch, so each style says
 * which of them has another colour.
 */
function oneDarkTheme(palette: OneDarkPalette, overlay: Color, currentRow: Color): Theme {
  const { black, blue, cyan, fg, green, grey, lightGrey, orange, purple, red, yellow } = palette
  return {
    background: palette.bg0,
    overlay,
    currentRow,
    selection: palette.bg3,
    cursor: palette.bgBlue,
    // `bg0` is what onedark.nvim writes with on a colour, but it is hard to read in `light`.
    onCursor: black,
    text: fg,
    muted: lightGrey,
    faint: grey,
    border: grey,
    focus: blue,
    onAccent: black,
    match: palette.bgYellow,
    success: green,
    warning: yellow,
    error: red,
    added: green,
    // Not blue, which is the colour of the focus.
    changed: yellow,
    removed: red,
    series: [blue, orange, cyan, green, purple, yellow],
    syntax: {
      keyword: purple,
      string: green,
      number: orange,
      // Lighter than the `grey` of onedark.nvim: a comment has to be read.
      comment: lightGrey,
      function: blue,
      parameter: red,
    },
  }
}

/**
 * The style `deep` of onedark.nvim. Its `bg2` cannot be told from the selection, so dialogs have the
 * colour of its side windows.
 */
export const oneDarkDeepTheme: Theme = oneDarkTheme(deepPalette, deepPalette.bgD, deepPalette.bg1)

/** The style `light` of onedark.nvim. Its `bgD` is too dark to read colours on. */
export const oneDarkLightTheme: Theme = oneDarkTheme(
  lightPalette,
  lightPalette.bg1,
  lightPalette.bg2,
)

/**
 * The 16 colours the user chose for the terminal, on its own background. It cannot know whether
 * that background is dark or light, so it only uses what reads on both: dialogs rely on their
 * border, and the current row on its cursor.
 */
export const terminalTheme: Theme = {
  background: "default",
  overlay: "default",
  currentRow: "default",
  selection: 8,
  cursor: 4,
  onCursor: 15,
  text: "default",
  muted: 8,
  faint: 8,
  border: 8,
  focus: 6,
  onAccent: 0,
  match: 3,
  success: 2,
  warning: 3,
  error: 1,
  added: 2,
  changed: 3,
  removed: 1,
  series: [6, 3, 5, 2, 4, 1],
  syntax: { keyword: 5, string: 2, number: 3, comment: 8, function: 6, parameter: 13 },
}

/** The built-in themes, by the name used in the settings and on the command line. */
export const themes: Readonly<Record<ThemeName, Theme>> = {
  onedark_deep: oneDarkDeepTheme,
  onedark_light: oneDarkLightTheme,
  dark: darkTheme,
  light: lightTheme,
  terminal: terminalTheme,
}

/** The names of the 16 colours of a terminal, by their number. */
const paletteNames: readonly string[] = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "gray",
  "bright-red",
  "bright-green",
  "bright-yellow",
  "bright-blue",
  "bright-magenta",
  "bright-cyan",
  "bright-white",
]

/** Other names of `gray`. */
const otherGrays: readonly string[] = ["grey", "bright-black"]

/** How a colour is written in the settings, to follow "Write". */
export const colorFormats = "#rrggbb, a number from 0 to 255, default, or a name such as bright-red"

/** The colour a text names, or undefined when it names none. */
export function parseColor(text: string): Color | undefined {
  const name = text.trim().toLowerCase()
  if (name === "default") {
    return "default"
  }
  if (/^#[0-9a-f]{6}$/.test(name)) {
    return `#${name.slice(1)}`
  }
  if (/^\d{1,3}$/.test(name)) {
    const index = Number(name)
    return index <= 255 ? index : undefined
  }
  const index = paletteNames.indexOf(otherGrays.includes(name) ? "gray" : name)
  return index < 0 ? undefined : index
}

/** Writes a colour as in the settings, by its name when it has one. */
export function formatColor(color: Color): string {
  return typeof color === "number" ? (paletteNames[color] ?? String(color)) : color
}

/**
 * Copies a theme with each colour replaced by what `change` returns. It receives the name of the
 * token, as in the settings: `current_row`, `syntax.keyword`, or `series.1` for the first series.
 */
export function mapColors(theme: Theme, change: (token: string, color: Color) => Color): Theme {
  const { syntax } = theme
  return {
    background: change("background", theme.background),
    overlay: change("overlay", theme.overlay),
    currentRow: change("current_row", theme.currentRow),
    selection: change("selection", theme.selection),
    cursor: change("cursor", theme.cursor),
    onCursor: change("on_cursor", theme.onCursor),
    text: change("text", theme.text),
    muted: change("muted", theme.muted),
    faint: change("faint", theme.faint),
    border: change("border", theme.border),
    focus: change("focus", theme.focus),
    onAccent: change("on_accent", theme.onAccent),
    match: change("match", theme.match),
    success: change("success", theme.success),
    warning: change("warning", theme.warning),
    error: change("error", theme.error),
    added: change("added", theme.added),
    changed: change("changed", theme.changed),
    removed: change("removed", theme.removed),
    series: theme.series.map((color, index) => change(`series.${index + 1}`, color)),
    syntax: {
      keyword: change("syntax.keyword", syntax.keyword),
      string: change("syntax.string", syntax.string),
      number: change("syntax.number", syntax.number),
      comment: change("syntax.comment", syntax.comment),
      function: change("syntax.function", syntax.function),
      parameter: change("syntax.parameter", syntax.parameter),
    },
  }
}

/** The colours of a theme by the name of their token, in the order of `Theme`. */
export function colorsOf(theme: Theme): ReadonlyMap<string, Color> {
  const colors = new Map<string, Color>()
  mapColors(theme, (token, color) => {
    colors.set(token, color)
    return color
  })
  return colors
}

/** How much light a `#rrggbb` gives, from 0 to 1, as WCAG defines it. */
function luminance(color: string): number {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((at) => {
    const channel = Number.parseInt(color.slice(at, at + 2), 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}

/**
 * The contrast of two colours, from 1 to 21, as WCAG defines it. Null when one of them is a colour
 * of the terminal, which nobody knows.
 */
export function contrast(one: Color, other: Color): number | null {
  if (typeof one === "number" || typeof other === "number") {
    return null
  }
  if (one === "default" || other === "default") {
    return null
  }
  const [first, second] = [luminance(one), luminance(other)]
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)
}

/** Below this contrast with the cursor, a colour cannot be read on it. */
const leastOnCursor = 1.5

/**
 * The theme to draw a row with when the cursor is on it. What is written in a neutral colour
 * becomes `onCursor`. Status colours keep their meaning, except those that cannot be read there.
 */
export function cursorTheme(theme: Theme): Theme {
  const { cursor, onCursor } = theme
  const readable = (color: Color) =>
    (contrast(color, cursor) ?? leastOnCursor) < leastOnCursor ? onCursor : color
  return {
    background: cursor,
    overlay: theme.overlay,
    currentRow: theme.currentRow,
    selection: theme.selection,
    cursor,
    onCursor,
    text: onCursor,
    muted: onCursor,
    faint: onCursor,
    border: theme.border,
    focus: onCursor,
    onAccent: theme.onAccent,
    match: theme.match,
    success: readable(theme.success),
    warning: readable(theme.warning),
    error: readable(theme.error),
    added: readable(theme.added),
    changed: readable(theme.changed),
    removed: readable(theme.removed),
    series: theme.series,
    syntax: theme.syntax,
  }
}

/** The theme to draw the current row with, in a list without the focus. */
export function selectionTheme(theme: Theme): Theme {
  return onSurface(theme, theme.selection, theme.text, theme.muted, theme.focus)
}

/** The theme to draw with inside a dialog, on its background. */
export function overlayTheme(theme: Theme): Theme {
  return onSurface(theme, theme.overlay, theme.text, theme.muted, theme.focus)
}

function onSurface(
  theme: Theme,
  background: Color,
  text: Color,
  secondary: Color,
  focus: Color,
): Theme {
  return {
    background,
    overlay: theme.overlay,
    currentRow: theme.currentRow,
    selection: theme.selection,
    cursor: theme.cursor,
    onCursor: theme.onCursor,
    text,
    muted: secondary,
    faint: secondary,
    border: theme.border,
    focus,
    onAccent: theme.onAccent,
    match: theme.match,
    success: theme.success,
    warning: theme.warning,
    error: theme.error,
    added: theme.added,
    changed: theme.changed,
    removed: theme.removed,
    series: theme.series,
    syntax: theme.syntax,
  }
}

/** The same colours for the components of tui, which draw with the theme of the frame. */
export function componentTheme(theme: Theme): ComponentTheme {
  return {
    primary: { fg: theme.focus, bold: true },
    success: { fg: theme.success, bold: true },
    destructive: { fg: theme.error, bold: true },
    muted: { fg: theme.muted },
    highlight: { fg: theme.onCursor, bg: theme.cursor },
    selected: { fg: theme.focus, bold: true },
    code: { fg: theme.syntax.string },
    link: { fg: theme.focus, underline: true },
    heading: { fg: theme.text, bold: true },
    border: { fg: theme.border },
    match: { fg: theme.onAccent, bg: theme.match },
    disabled: { fg: theme.muted },
    hover: { underline: true },
    active: { fg: theme.focus, bold: true, underline: true },
    warning: { fg: theme.warning, bold: true },
    info: { fg: theme.focus },
    selection: { bg: theme.selection },
    focusBorder: { fg: theme.focus, bold: true },
    surface: { fg: theme.text, bg: theme.overlay },
  }
}
