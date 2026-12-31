// The settings with a fixed name: what they accept and how they change the others. `config.toml`,
// `:set` and the documentation all follow this list.
import {
  defaultSettings,
  type GlyphSet,
  glyphSets,
  type MainArrangement,
  mainArrangements,
  type Settings,
  type ThemeName,
  themeNames,
} from "./settings.ts"

/** The value of a setting with a fixed name. */
export type SettingValue = string | number | boolean

/** A setting with a fixed name. `[theme]` and `[keys]` hold names of their own instead. */
export interface SettingDefinition {
  readonly section: string
  readonly name: string
  /** What it does, for the documentation. */
  readonly description: string
  /** The values it accepts, to follow "must be". */
  readonly expected: string
  /** Its value in `defaultSettings`. A setting whose default is null is a text. */
  readonly defaultValue: SettingValue | null
  /** Set when a repository may not choose it. */
  readonly userOnly: boolean
  /** Its value in some settings. */
  readonly read: (settings: Settings) => SettingValue | null
  /** Returns the settings with this one changed, or undefined when the value is not accepted. */
  readonly apply: (settings: Settings, value: SettingValue) => Settings | undefined
}

const maxWindowSize = 10_000

// Changed settings are written in full, never as `{ ...settings, ui }`: the native build has to
// know the order of their keys.
function withUi(
  settings: Settings,
  mouse: boolean,
  theme: ThemeName,
  glyphs: GlyphSet,
  nullText: string,
): Settings {
  return {
    ui: { mouse, theme, glyphs, nullText },
    theme: settings.theme,
    keys: settings.keys,
    editor: settings.editor,
    grid: settings.grid,
    layout: settings.layout,
  }
}

function withMainArrangement(settings: Settings, main: MainArrangement): Settings {
  return {
    ui: settings.ui,
    theme: settings.theme,
    keys: settings.keys,
    editor: settings.editor,
    grid: settings.grid,
    layout: { main },
  }
}

/** The settings with another built-in theme. */
export function withThemeName(settings: Settings, name: ThemeName): Settings {
  const { mouse, glyphs, nullText } = settings.ui
  return withUi(settings, mouse, name, glyphs, nullText)
}

/** The settings with a colour given to one theme token, in place of the one it was given before. */
export function withThemeColor(
  settings: Settings,
  token: string,
  color: string,
  file: string,
): Settings {
  const others = settings.theme.filter((other) => other.token !== token)
  return {
    ui: settings.ui,
    theme: [...others, { token, color, file }],
    keys: settings.keys,
    editor: settings.editor,
    grid: settings.grid,
    layout: settings.layout,
  }
}

/** Every setting with a fixed name, in the order of the documentation. */
export const settingDefinitions: readonly SettingDefinition[] = [
  {
    section: "ui",
    name: "mouse",
    description:
      "Whether PostuiSQL takes the mouse. When it does not, the terminal selects text as usual.",
    expected: "true or false",
    defaultValue: defaultSettings.ui.mouse,
    userOnly: false,
    read: (settings) => settings.ui.mouse,
    apply: (settings, value) =>
      typeof value === "boolean"
        ? withUi(settings, value, settings.ui.theme, settings.ui.glyphs, settings.ui.nullText)
        : undefined,
  },
  {
    section: "ui",
    name: "theme",
    description:
      "The built-in theme. `--theme` wins over it. `terminal` only uses the 16 colours of the terminal.",
    expected: `${themeNames.slice(0, -1).join(", ")} or ${themeNames.at(-1) ?? ""}`,
    defaultValue: defaultSettings.ui.theme,
    userOnly: false,
    read: (settings) => settings.ui.theme,
    apply: (settings, value) => {
      const name = themeNames.find((theme) => theme === value)
      return name === undefined ? undefined : withThemeName(settings, name)
    },
  },
  {
    section: "ui",
    name: "glyphs",
    description:
      "What lines, marks and bars are drawn with. `ascii` is for a font or a terminal that does not have the others.",
    expected: glyphSets.join(" or "),
    defaultValue: defaultSettings.ui.glyphs,
    userOnly: false,
    read: (settings) => settings.ui.glyphs,
    apply: (settings, value) => {
      const { mouse, theme, nullText } = settings.ui
      const glyphs = glyphSets.find((one) => one === value)
      return glyphs === undefined ? undefined : withUi(settings, mouse, theme, glyphs, nullText)
    },
  },
  {
    section: "ui",
    name: "null_text",
    description: "What the grid shows for NULL.",
    expected: "text",
    defaultValue: defaultSettings.ui.nullText,
    userOnly: false,
    read: (settings) => settings.ui.nullText,
    apply: (settings, value) =>
      typeof value === "string"
        ? withUi(settings, settings.ui.mouse, settings.ui.theme, settings.ui.glyphs, value)
        : undefined,
  },
  {
    section: "editor",
    name: "command",
    description:
      "The external editor, with its arguments. Without it, `$VISUAL` then `$EDITOR` are followed.",
    expected: "a command",
    defaultValue: defaultSettings.editor.command,
    // Otherwise a cloned repository could choose a program that runs on the user's computer.
    userOnly: true,
    read: (settings) => settings.editor.command,
    apply: (settings, value) =>
      typeof value === "string" && value.trim() !== ""
        ? {
            ui: settings.ui,
            theme: settings.theme,
            keys: settings.keys,
            editor: { command: value, autoPairs: settings.editor.autoPairs },
            grid: settings.grid,
            layout: settings.layout,
          }
        : undefined,
  },
  {
    section: "editor",
    name: "auto_pairs",
    description:
      "Whether the SQL editor closes the brackets and the quotes typed at the end of a line or before a space.",
    expected: "true or false",
    defaultValue: defaultSettings.editor.autoPairs,
    userOnly: false,
    read: (settings) => settings.editor.autoPairs,
    apply: (settings, value) =>
      typeof value === "boolean"
        ? {
            ui: settings.ui,
            theme: settings.theme,
            keys: settings.keys,
            editor: { command: settings.editor.command, autoPairs: value },
            grid: settings.grid,
            layout: settings.layout,
          }
        : undefined,
  },
  {
    section: "grid",
    name: "window_size",
    description: "How many rows are read at a time. A change applies to what is opened after it.",
    expected: `a whole number from 1 to ${maxWindowSize}`,
    defaultValue: defaultSettings.grid.windowSize,
    userOnly: false,
    read: (settings) => settings.grid.windowSize,
    apply: (settings, value) =>
      typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= maxWindowSize
        ? {
            ui: settings.ui,
            theme: settings.theme,
            keys: settings.keys,
            editor: settings.editor,
            grid: { windowSize: value },
            layout: settings.layout,
          }
        : undefined,
  },
  {
    section: "layout",
    name: "main",
    description:
      "How the SQL panel and the results are placed when PostuiSQL opens, until you place them with keys or `:layout`, which is remembered.",
    expected: mainArrangements.join(" or "),
    defaultValue: defaultSettings.layout.main,
    userOnly: false,
    read: (settings) => settings.layout.main,
    apply: (settings, value) => {
      const main = mainArrangements.find((one) => one === value)
      return main === undefined ? undefined : withMainArrangement(settings, main)
    },
  },
]
