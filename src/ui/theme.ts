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
  dark: darkTheme,
  light: lightTheme,
  terminal: terminalTheme,
}

/**
 * The theme to draw a row with when the cursor is on it. What is written in a neutral colour
 * becomes `onCursor`; status colours keep their meaning.
 */
export function cursorTheme(theme: Theme): Theme {
  return onSurface(theme, theme.cursor, theme.onCursor, theme.onCursor, theme.onCursor)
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
