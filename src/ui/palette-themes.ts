// The themes made from the palettes of other projects. Each one only uses the colours of its
// palette, for the roles they have there, and `theme.test.ts` checks them against the source. Where
// a palette has too few shades for our surfaces, a comment names the two colours that are mixed.
import type { Color } from "tui"
import type { Theme } from "./theme.ts"

/** What a palette has to give. The other tokens of a theme follow from these. */
interface Roles {
  readonly background: Color
  readonly overlay: Color
  readonly currentRow: Color
  readonly selection: Color
  readonly cursor: Color
  readonly onCursor: Color
  readonly text: Color
  /** Also the comments of SQL, which have to be read. */
  readonly muted: Color
  readonly faint: Color
  readonly border: Color
  readonly focus: Color
  readonly onAccent: Color
  readonly match: Color
  /** What went well, and a row to insert. */
  readonly good: Color
  /** A warning, and a value to update. */
  readonly notable: Color
  /** An error, and a row to delete. */
  readonly bad: Color
  readonly series: readonly Color[]
  readonly keyword: Color
  readonly string: Color
  readonly number: Color
  readonly function: Color
  readonly parameter: Color
}

function themeOfRoles(roles: Roles): Theme {
  return {
    background: roles.background,
    overlay: roles.overlay,
    currentRow: roles.currentRow,
    selection: roles.selection,
    cursor: roles.cursor,
    onCursor: roles.onCursor,
    text: roles.text,
    muted: roles.muted,
    faint: roles.faint,
    border: roles.border,
    focus: roles.focus,
    onAccent: roles.onAccent,
    match: roles.match,
    success: roles.good,
    warning: roles.notable,
    error: roles.bad,
    added: roles.good,
    changed: roles.notable,
    removed: roles.bad,
    series: roles.series,
    syntax: {
      keyword: roles.keyword,
      string: roles.string,
      number: roles.number,
      comment: roles.muted,
      function: roles.function,
      parameter: roles.parameter,
    },
  }
}

// The styles `deep` and `light` of `lua/onedark/palette.lua` in onedark.nvim, with the roles of its
// `lua/onedark/highlights.lua`, at commit b011f0eb58f2ffb2d84dc10017e28f3adf6db5a3:
// https://github.com/navarasu/onedark.nvim, MIT License, Copyright (c) 2021 Navarasu.
//
// The current line and the floating windows share `bg1` there. Here they can touch, so one of them
// has another colour. Text on a colour is `black`, easier to read than `bg0`. Comments are
// `light_grey` rather than `grey`, and a change is yellow because blue is the focus.

/** The style `deep` of onedark.nvim. Dialogs are `bg_d`, since `bg2` looks like the selection. */
export const oneDarkDeepTheme: Theme = themeOfRoles({
  background: "#1a212e",
  overlay: "#141b24",
  currentRow: "#21283b",
  selection: "#2a324a",
  cursor: "#54b0fd",
  onCursor: "#0c0e15",
  text: "#93a4c3",
  muted: "#6c7d9c",
  faint: "#455574",
  border: "#455574",
  focus: "#41a7fc",
  onAccent: "#0c0e15",
  match: "#f2cc81",
  good: "#8bcd5b",
  notable: "#efbd5d",
  bad: "#f65866",
  series: ["#41a7fc", "#dd9046", "#34bfd0", "#8bcd5b", "#c75ae8", "#efbd5d"],
  keyword: "#c75ae8",
  string: "#8bcd5b",
  number: "#dd9046",
  function: "#41a7fc",
  parameter: "#f65866",
})

/** The style `light` of onedark.nvim. The current row is `bg2`, since `bg_d` is too dark. */
export const oneDarkLightTheme: Theme = themeOfRoles({
  background: "#fafafa",
  overlay: "#f0f0f0",
  currentRow: "#e6e6e6",
  selection: "#dcdcdc",
  cursor: "#68aee8",
  onCursor: "#101012",
  text: "#383a42",
  muted: "#818387",
  faint: "#a0a1a7",
  border: "#a0a1a7",
  focus: "#4078f2",
  onAccent: "#101012",
  match: "#e2c792",
  good: "#50a14f",
  notable: "#986801",
  bad: "#e45649",
  series: ["#4078f2", "#c18401", "#0184bc", "#50a14f", "#a626a4", "#986801"],
  keyword: "#a626a4",
  string: "#50a14f",
  number: "#c18401",
  function: "#4078f2",
  parameter: "#e45649",
})

// `palette.json` of Catppuccin, at commit 07d02aa110ef9eb7e7427afca5c73ba9cf7f8ebd:
// https://github.com/catppuccin/palette, MIT License, Copyright (c) 2021 Catppuccin.

/** The flavour Latte of Catppuccin. Warnings are `peach` and a match is `teal`: `yellow` is too light. */
export const catppuccinLatteTheme: Theme = themeOfRoles({
  background: "#eff1f5",
  overlay: "#e6e9ef",
  currentRow: "#dce0e8",
  selection: "#ccd0da",
  cursor: "#1e66f5",
  onCursor: "#eff1f5",
  text: "#4c4f69",
  muted: "#6c6f85",
  faint: "#9ca0b0",
  border: "#9ca0b0",
  focus: "#8839ef",
  onAccent: "#eff1f5",
  match: "#179299",
  good: "#40a02b",
  notable: "#fe640b",
  bad: "#d20f39",
  series: ["#1e66f5", "#fe640b", "#209fb5", "#d20f39", "#8839ef", "#40a02b"],
  keyword: "#8839ef",
  string: "#40a02b",
  number: "#fe640b",
  function: "#1e66f5",
  parameter: "#e64553",
})

/** The flavour Mocha of Catppuccin. */
export const catppuccinMochaTheme: Theme = themeOfRoles({
  background: "#1e1e2e",
  overlay: "#181825",
  currentRow: "#313244",
  selection: "#45475a",
  cursor: "#89b4fa",
  onCursor: "#11111b",
  text: "#cdd6f4",
  muted: "#9399b2",
  faint: "#6c7086",
  border: "#585b70",
  focus: "#cba6f7",
  onAccent: "#11111b",
  match: "#f9e2af",
  good: "#a6e3a1",
  notable: "#f9e2af",
  bad: "#f38ba8",
  series: ["#89b4fa", "#fab387", "#f5c2e7", "#f9e2af", "#f38ba8", "#a6e3a1"],
  keyword: "#cba6f7",
  string: "#a6e3a1",
  number: "#fab387",
  function: "#89b4fa",
  parameter: "#eba0ac",
})

// The table of `README.md` in Dracula, at commit f7dd2bb6a8a35637a398e8a8a3a0bab5174aa18d:
// https://github.com/dracula/dracula-theme, MIT License, Copyright (c) 2023 Dracula Theme.

/**
 * Dracula. It has one colour for the current line and the selection, so the current row is half-way
 * from the background to it, and dialogs a quarter of the way.
 */
export const draculaTheme: Theme = themeOfRoles({
  background: "#282a36",
  overlay: "#2f313f",
  currentRow: "#363948",
  selection: "#44475a",
  cursor: "#8be9fd",
  onCursor: "#282a36",
  text: "#f8f8f2",
  muted: "#6272a4",
  faint: "#6272a4",
  border: "#6272a4",
  focus: "#bd93f9",
  onAccent: "#282a36",
  match: "#f1fa8c",
  good: "#50fa7b",
  notable: "#ffb86c",
  bad: "#ff5555",
  series: ["#bd93f9", "#ffb86c", "#ff79c6", "#f1fa8c", "#8be9fd", "#ff5555"],
  keyword: "#ff79c6",
  string: "#f1fa8c",
  number: "#bd93f9",
  function: "#50fa7b",
  parameter: "#ffb86c",
})

// `colors/gruvbox.vim` of Gruvbox, medium contrast, at commit
// ef8864bb42bf244f0295d1c5a403b27e3d139695: https://github.com/morhetz/gruvbox, MIT/X11 by its
// README, by morhetz.
//
// Functions have the green of strings there. Here they are aqua, to be told apart.

/** Gruvbox, dark. */
export const gruvboxDarkTheme: Theme = themeOfRoles({
  background: "#282828",
  overlay: "#1d2021",
  currentRow: "#3c3836",
  selection: "#504945",
  cursor: "#83a598",
  onCursor: "#1d2021",
  text: "#ebdbb2",
  muted: "#a89984",
  faint: "#7c6f64",
  border: "#665c54",
  focus: "#fe8019",
  onAccent: "#1d2021",
  match: "#fabd2f",
  good: "#b8bb26",
  notable: "#fabd2f",
  bad: "#fb4934",
  series: ["#83a598", "#fe8019", "#458588", "#8ec07c", "#d65d0e", "#fabd2f"],
  keyword: "#fb4934",
  string: "#b8bb26",
  number: "#d3869b",
  function: "#8ec07c",
  parameter: "#83a598",
})

/** Gruvbox, light. */
export const gruvboxLightTheme: Theme = themeOfRoles({
  background: "#fbf1c7",
  overlay: "#f2e5bc",
  currentRow: "#ebdbb2",
  selection: "#d5c4a1",
  cursor: "#076678",
  onCursor: "#f9f5d7",
  text: "#3c3836",
  muted: "#7c6f64",
  faint: "#a89984",
  border: "#bdae93",
  focus: "#af3a03",
  onAccent: "#f9f5d7",
  match: "#b57614",
  good: "#79740e",
  notable: "#b57614",
  bad: "#9d0006",
  series: ["#076678", "#9d0006", "#458588", "#cc241d", "#8f3f71", "#b57614"],
  keyword: "#9d0006",
  string: "#79740e",
  number: "#8f3f71",
  function: "#427b58",
  parameter: "#076678",
})

// `src/nord.css` of Nord, at commit 1cef71605416a222e57225b544540ce0fcec18d4:
// https://github.com/nordtheme/nord, MIT License, Copyright (c) 2016-present Sven Greb.

/**
 * Nord. Its colour for comments, `nord3`, cannot be read on `nord0` and nothing comes between it and
 * the text, so what is muted has a blue, `nord9`, and what is faint a darker one, `nord10`. Dialogs are
 * half-way from `nord0` to `nord1`, the current row.
 */
export const nordTheme: Theme = themeOfRoles({
  background: "#2e3440",
  overlay: "#353b49",
  currentRow: "#3b4252",
  selection: "#434c5e",
  cursor: "#8fbcbb",
  onCursor: "#2e3440",
  text: "#eceff4",
  muted: "#81a1c1",
  faint: "#5e81ac",
  border: "#4c566a",
  focus: "#88c0d0",
  onAccent: "#2e3440",
  match: "#ebcb8b",
  good: "#a3be8c",
  notable: "#ebcb8b",
  bad: "#bf616a",
  series: ["#88c0d0", "#d08770", "#5e81ac", "#ebcb8b", "#b48ead", "#bf616a"],
  keyword: "#81a1c1",
  string: "#a3be8c",
  number: "#b48ead",
  function: "#88c0d0",
  parameter: "#d08770",
})

// The main variant of `palette.json` in Rosé Pine, at commit
// 92af52b465ab6e47437aca223c9b8d3009a2023b: https://github.com/rose-pine/rose-pine-palette, MIT
// License, Copyright (c) mvllow.

/** Rosé Pine. It has no colour for a selection: this one is 35% of the way from overlay to muted. */
export const rosePineTheme: Theme = themeOfRoles({
  background: "#191724",
  overlay: "#26233a",
  currentRow: "#1f1d2e",
  selection: "#3f3c55",
  cursor: "#ebbcba",
  onCursor: "#191724",
  text: "#e0def4",
  muted: "#908caa",
  faint: "#6e6a86",
  border: "#6e6a86",
  focus: "#c4a7e7",
  onAccent: "#191724",
  match: "#f6c177",
  good: "#9ccfd8",
  notable: "#f6c177",
  bad: "#eb6f92",
  series: ["#9ccfd8", "#f6c177", "#c4a7e7", "#31748f", "#ebbcba", "#eb6f92"],
  keyword: "#31748f",
  string: "#f6c177",
  number: "#ebbcba",
  function: "#ebbcba",
  parameter: "#c4a7e7",
})

// The values in `README.md` of Solarized, at commit 62f656a02f93c5190a8753159e34b385588d5ff3:
// https://github.com/altercation/solarized, MIT License, Copyright (c) 2011 Ethan Schoonover.
//
// It has two backgrounds in each mode. The current row is the second one, dialogs are half-way
// between both, and the selection is 20% of the way from the second one to the next shade. Text is
// the shade for emphasis, easier to read than the one of the body.

/** Solarized, dark. */
export const solarizedDarkTheme: Theme = themeOfRoles({
  background: "#002b36",
  overlay: "#04313c",
  currentRow: "#073642",
  selection: "#17414c",
  cursor: "#2aa198",
  onCursor: "#002b36",
  text: "#93a1a1",
  muted: "#657b83",
  faint: "#586e75",
  border: "#586e75",
  focus: "#268bd2",
  onAccent: "#002b36",
  match: "#b58900",
  good: "#859900",
  notable: "#b58900",
  bad: "#dc322f",
  series: ["#268bd2", "#cb4b16", "#2aa198", "#6c71c4", "#859900", "#d33682"],
  keyword: "#859900",
  string: "#2aa198",
  number: "#d33682",
  function: "#268bd2",
  parameter: "#cb4b16",
})

/** Solarized, light. */
export const solarizedLightTheme: Theme = themeOfRoles({
  background: "#fdf6e3",
  overlay: "#f6efdc",
  currentRow: "#eee8d5",
  selection: "#dcdacb",
  cursor: "#2aa198",
  onCursor: "#002b36",
  text: "#586e75",
  muted: "#657b83",
  faint: "#93a1a1",
  border: "#93a1a1",
  focus: "#268bd2",
  onAccent: "#002b36",
  match: "#b58900",
  good: "#859900",
  notable: "#b58900",
  bad: "#dc322f",
  series: ["#268bd2", "#cb4b16", "#2aa198", "#6c71c4", "#859900", "#d33682"],
  keyword: "#859900",
  string: "#2aa198",
  number: "#d33682",
  function: "#268bd2",
  parameter: "#cb4b16",
})

// `lua/tokyonight/colors/night.lua`, over `storm.lua`, of Tokyo Night, at commit
// 590951094a8f0b422b17c45788500fd719de86aa: https://github.com/folke/tokyonight.nvim, Apache License
// 2.0, by folke.

/** Tokyo Night, the style `night`. */
export const tokyoNightTheme: Theme = themeOfRoles({
  background: "#1a1b26",
  overlay: "#16161e",
  currentRow: "#292e42",
  selection: "#3b4261",
  cursor: "#7aa2f7",
  onCursor: "#0c0e14",
  text: "#c0caf5",
  muted: "#737aa2",
  faint: "#545c7e",
  border: "#414868",
  focus: "#7dcfff",
  onAccent: "#0c0e14",
  match: "#ff9e64",
  good: "#9ece6a",
  notable: "#e0af68",
  bad: "#f7768e",
  series: ["#7aa2f7", "#ff9e64", "#73daca", "#db4b4b", "#2ac3de", "#f7768e"],
  keyword: "#bb9af7",
  string: "#9ece6a",
  number: "#ff9e64",
  function: "#7aa2f7",
  parameter: "#e0af68",
})
