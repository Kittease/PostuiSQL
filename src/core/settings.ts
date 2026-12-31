import type { PanelLayout } from "./panel-layout.ts"

/** Changes the keys of one action. */
export interface KeyOverride {
  /** `global`, `panel:<name>` or `component:<name>`, or null for every context of the action. */
  readonly context: string | null
  /** The id of the action, such as `grid.delete-row`. */
  readonly action: string
  /** The sequences that replace the default ones. Empty to unbind the action. */
  readonly keys: readonly string[]
  /** The file it comes from, to name it when the action or the keys are refused. */
  readonly file: string
}

/** A built-in theme. `terminal` keeps the colours and the background of the terminal. */
export type ThemeName =
  | "onedark_deep"
  | "onedark_light"
  | "catppuccin_latte"
  | "catppuccin_mocha"
  | "dracula"
  | "gruvbox_dark"
  | "gruvbox_light"
  | "nord"
  | "rose_pine"
  | "solarized_dark"
  | "solarized_light"
  | "tokyo_night"
  | "dark"
  | "light"
  | "terminal"

/** Every built-in theme, in the order they are listed to the user. */
export const themeNames: readonly ThemeName[] = [
  "onedark_deep",
  "onedark_light",
  "catppuccin_latte",
  "catppuccin_mocha",
  "dracula",
  "gruvbox_dark",
  "gruvbox_light",
  "nord",
  "rose_pine",
  "solarized_dark",
  "solarized_light",
  "tokyo_night",
  "dark",
  "light",
  "terminal",
]

/** What the interface draws its lines, marks and bars with. */
export type GlyphSet = "unicode" | "ascii"

/** Every set of glyphs, the default one first. */
export const glyphSets: readonly GlyphSet[] = ["unicode", "ascii"]

/** The name of the layout that PostuiSQL starts with. */
export const defaultLayoutName = "default"

/** A layout of the panels that has a name, to go to it. */
export interface NamedLayout {
  readonly name: string
  readonly layout: PanelLayout
}

/** Whether a layout can have that name. A line is never a name: it starts with something else. */
export function isLayoutName(text: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_-]*$/.test(text)
}

/** The colour given to one theme token. */
export interface ThemeOverride {
  readonly token: string
  /** As written in the file. Whether it is a colour is for the theme to say. */
  readonly color: string
  /** The file it comes from, to name it when the token or the colour is refused, or `:set`. */
  readonly file: string
}

/** The content of `config.toml`, completed with the defaults, or what the session made of it. */
export interface Settings {
  readonly ui: {
    readonly mouse: boolean
    readonly theme: ThemeName
    readonly glyphs: GlyphSet
    /** What the grid draws for NULL. */
    readonly nullText: string
  }
  /** At most one for each token. */
  readonly theme: readonly ThemeOverride[]
  /**
   * At most one for each action and context. Those for one context come last, so that applying
   * them in order lets them win over those for every context.
   */
  readonly keys: readonly KeyOverride[]
  readonly editor: {
    /** The external editor, or null to follow `$VISUAL` and `$EDITOR`. */
    readonly command: string | null
    /** Whether the SQL editor closes the brackets and the quotes that are typed. */
    readonly autoPairs: boolean
  }
  readonly grid: {
    /** How many rows are read at a time. */
    readonly windowSize: number
  }
  /**
   * At most one for each name, in the order of the files. `default` is only there when a file
   * changes it.
   */
  readonly layout: readonly NamedLayout[]
}

/** The settings used when no file changes them. */
export const defaultSettings: Settings = {
  ui: { mouse: true, theme: "onedark_deep", glyphs: "unicode", nullText: "NULL" },
  theme: [],
  keys: [],
  editor: { command: null, autoPairs: true },
  grid: { windowSize: 200 },
  layout: [],
}
