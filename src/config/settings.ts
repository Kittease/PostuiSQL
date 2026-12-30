// The settings of `config.toml`: the user file, then the repository file, over the defaults.
//
// A mistake in a file never stops the app. It is reported, and the value it concerns is ignored.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { ConfigLocations, ConfigScope } from "./paths.ts"
import { formatKey, isTable } from "./toml/format.ts"
import { parseToml, TomlError, type TomlTable, type TomlValue } from "./toml/parse.ts"

/** The name of the settings file in each configuration directory. */
export const settingsFileName = "config.toml"

/** The colour given to one theme token. */
export interface ThemeOverride {
  readonly token: string
  /** As written in the file. Whether it is a colour is for the theme to say. */
  readonly color: string
  /** The file it comes from, to name it when the token or the colour is refused. */
  readonly file: string
}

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

/** The content of `config.toml`, completed with the defaults. */
export interface Settings {
  readonly ui: {
    readonly mouse: boolean
    /** The name of a built-in theme. */
    readonly theme: string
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
  }
  readonly grid: {
    /** How many rows are read at a time. */
    readonly windowSize: number
  }
}

/** The settings used when no file changes them. */
export const defaultSettings: Settings = {
  ui: { mouse: true, theme: "dark", nullText: "NULL" },
  theme: [],
  keys: [],
  editor: { command: null },
  grid: { windowSize: 200 },
}

/** Something wrong in a settings file. The rest of the file still applies. */
export interface SettingsProblem {
  readonly file: string
  /** Counted from 1, or null when only the key is known. */
  readonly line: number | null
  /** The key at fault, such as `ui.mouse`, or null when the whole file is. */
  readonly key: string | null
  /** A sentence for the user that names the file and the key. */
  readonly message: string
}

/** The settings in force, and what was ignored to obtain them. */
export interface LoadedSettings {
  readonly value: Settings
  readonly problems: readonly SettingsProblem[]
}

/** A setting with a fixed name. `[theme]` and `[keys]` hold names of their own instead. */
export interface SettingDefinition {
  readonly section: string
  readonly name: string
  /** What it does, for the documentation. */
  readonly description: string
  /** The values it accepts, to follow "must be". */
  readonly expected: string
  /** Its value in `defaultSettings`. */
  readonly defaultValue: string | number | boolean | null
  /** Set when a repository may not choose it. */
  readonly userOnly: boolean
  /** Returns the settings with this one changed, or undefined when the value is not accepted. */
  readonly apply: (settings: Settings, value: TomlValue) => Settings | undefined
}

const maxWindowSize = 10_000

/** Every setting with a fixed name, in the order of the documentation. */
export const settingDefinitions: readonly SettingDefinition[] = [
  {
    section: "ui",
    name: "mouse",
    description: "Whether the mouse can be used.",
    expected: "true or false",
    defaultValue: defaultSettings.ui.mouse,
    userOnly: false,
    apply: (settings, value) =>
      typeof value === "boolean"
        ? { ...settings, ui: { ...settings.ui, mouse: value } }
        : undefined,
  },
  {
    section: "ui",
    name: "theme",
    description: "The name of a built-in theme.",
    expected: "the name of a theme in quotes",
    defaultValue: defaultSettings.ui.theme,
    userOnly: false,
    apply: (settings, value) =>
      isFilled(value) ? { ...settings, ui: { ...settings.ui, theme: value } } : undefined,
  },
  {
    section: "ui",
    name: "null_text",
    description: "What the grid shows for NULL.",
    expected: "text in quotes",
    defaultValue: defaultSettings.ui.nullText,
    userOnly: false,
    apply: (settings, value) =>
      typeof value === "string"
        ? { ...settings, ui: { ...settings.ui, nullText: value } }
        : undefined,
  },
  {
    section: "editor",
    name: "command",
    description: "The external editor. Without it, $VISUAL then $EDITOR are followed.",
    expected: "a command in quotes",
    defaultValue: defaultSettings.editor.command,
    // Otherwise a cloned repository could choose a program that runs on the user's computer.
    userOnly: true,
    apply: (settings, value) =>
      isFilled(value) ? { ...settings, editor: { command: value } } : undefined,
  },
  {
    section: "grid",
    name: "window_size",
    description: "How many rows are read at a time.",
    expected: `a whole number from 1 to ${maxWindowSize}`,
    defaultValue: defaultSettings.grid.windowSize,
    userOnly: false,
    apply: (settings, value) =>
      typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= maxWindowSize
        ? { ...settings, grid: { windowSize: value } }
        : undefined,
  },
]

const sections = ["ui", "theme", "keys", "editor", "grid"]

/**
 * Reads the settings of both scopes. A repository value replaces the user value of the same key.
 * It never throws because of a file: a missing one is normal, and anything wrong in the others is
 * listed in `problems`.
 */
export function loadSettings(locations: ConfigLocations): LoadedSettings {
  const problems: SettingsProblem[] = []
  let settings = readScope(defaultSettings, locations.user, "user", problems)
  if (locations.repository !== undefined) {
    settings = readScope(settings, locations.repository, "repository", problems)
  }
  return { value: settings, problems }
}

function readScope(
  settings: Settings,
  directory: string,
  scope: ConfigScope,
  problems: SettingsProblem[],
): Settings {
  const file = join(directory, settingsFileName)
  const table = readTable(file, problems)
  return table === undefined ? settings : new Reader(settings, file, scope, problems).read(table)
}

function readTable(file: string, problems: SettingsProblem[]): TomlTable | undefined {
  let text: string
  try {
    text = readFileSync(file, "utf8")
  } catch (error) {
    if (!isMissing(error)) {
      const reason = error instanceof Error ? error.message : String(error)
      const message = `Could not read ${file}, so its settings are ignored: ${reason}`
      problems.push({ file, line: null, key: null, message })
    }
    return undefined
  }
  try {
    return parseToml(text, file)
  } catch (error) {
    if (!(error instanceof TomlError)) {
      throw error
    }
    const message = `${error.message} The settings of this file are ignored until it is fixed.`
    problems.push({ file, line: error.line, key: null, message })
    return undefined
  }
}

/** Tells whether reading failed because there is no such file. */
function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT"
}

function isFilled(value: TomlValue): value is string {
  return typeof value === "string" && value.trim() !== ""
}

/** Tells whether a name in `[keys]` is a context, as the keymap writes them, and not an action. */
function isContext(name: string): boolean {
  return name === "global" || name.startsWith("panel:") || name.startsWith("component:")
}

/** Puts the content of one file over settings. */
class Reader {
  private settings: Settings
  private readonly file: string
  private readonly scope: ConfigScope
  private readonly problems: SettingsProblem[]

  constructor(settings: Settings, file: string, scope: ConfigScope, problems: SettingsProblem[]) {
    this.settings = settings
    this.file = file
    this.scope = scope
    this.problems = problems
  }

  read(table: TomlTable): Settings {
    for (const [section, content] of Object.entries(table)) {
      if (!sections.includes(section)) {
        this.report([section], `is not known. The sections are ${sections.join(", ")}`)
      } else if (!isTable(content)) {
        this.report([section], `must be a section that starts with [${section}]`)
      } else if (section === "theme") {
        this.eachValue([section], content, (path, value) => this.themeOverride(path, value))
      } else if (section === "keys") {
        this.eachValue([section], content, (path, value) => this.keyOverride(path, value))
      } else {
        this.definedSettings(section, content)
      }
    }
    return this.settings
  }

  private definedSettings(section: string, content: TomlTable): void {
    const known = settingDefinitions.filter((definition) => definition.section === section)
    for (const [name, value] of Object.entries(content)) {
      const definition = known.find((candidate) => candidate.name === name)
      if (definition === undefined) {
        const names = known.map((candidate) => candidate.name).join(", ")
        this.report([section, name], `is not known. The settings of [${section}] are ${names}`)
        continue
      }
      if (definition.userOnly && this.scope === "repository") {
        this.report(
          [section, name],
          "cannot be set by a repository. Set it in .postuisql/config.toml in your home directory",
        )
        continue
      }
      const changed = definition.apply(this.settings, value)
      if (changed === undefined) {
        this.report([section, name], `must be ${definition.expected}`)
      } else {
        this.settings = changed
      }
    }
  }

  /**
   * Visits the values of a table and of the tables in it. TOML reads `grid.delete-row = "x"` as a
   * table named `grid`, while the user means one name with a dot.
   */
  private eachValue(
    path: string[],
    table: TomlTable,
    visit: (path: string[], value: TomlValue) => void,
  ): void {
    for (const [name, value] of Object.entries(table)) {
      if (isTable(value)) {
        this.eachValue([...path, name], value, visit)
      } else {
        visit([...path, name], value)
      }
    }
  }

  private themeOverride(path: string[], value: TomlValue): void {
    if (!isFilled(value)) {
      this.report(path, "must be a colour in quotes")
      return
    }
    const token = path.slice(1).join(".")
    const others = this.settings.theme.filter((other) => other.token !== token)
    const theme = [...others, { token, color: value, file: this.file }]
    this.settings = { ...this.settings, theme }
  }

  private keyOverride(path: string[], value: TomlValue): void {
    const first = path[1] ?? ""
    const context = isContext(first) ? first : null
    const action = path.slice(context === null ? 1 : 2).join(".")
    if (action === "") {
      this.report(path, `is a context. Write its actions below [${formatKey(path)}]`)
      return
    }
    const keys = keySequences(value)
    if (keys === undefined) {
      this.report(path, "must be keys in quotes, a list of them, or [] to unbind the action")
      return
    }
    const others = this.settings.keys.filter(
      (other) => other.action !== action || other.context !== context,
    )
    const all = [...others, { context, action, keys, file: this.file }]
    this.settings = {
      ...this.settings,
      keys: [
        ...all.filter((override) => override.context === null),
        ...all.filter((override) => override.context !== null),
      ],
    }
  }

  /** Reports a key. `reason` follows its name, without a final period. */
  private report(path: string[], reason: string): void {
    const key = formatKey(path)
    const message = `${this.file}: ${key} ${reason}. It is ignored.`
    this.problems.push({ file: this.file, line: null, key, message })
  }
}

/** Reads one sequence or a list of them. Returns undefined when it is neither. */
function keySequences(value: TomlValue): string[] | undefined {
  const items = Array.isArray(value) ? value : [value]
  const sequences: string[] = []
  for (const item of items) {
    if (!isFilled(item)) {
      return undefined
    }
    sequences.push(item)
  }
  return sequences
}
