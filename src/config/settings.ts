// The settings of `config.toml`: the user file, then the repository file, over the defaults.
//
// A mistake in a file never stops the app. It is reported, and the value it concerns is ignored.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  type ConfigProblem,
  defaultSettings,
  type Loaded,
  type Scope,
  type Settings,
} from "../core/index.ts"
import type { ConfigLocations } from "./paths.ts"
import { formatKey, isTable } from "./toml/format.ts"
import { parseToml, TomlError, TomlList, type TomlTable, type TomlValue } from "./toml/parse.ts"

/** The name of the settings file in each configuration directory. */
export const settingsFileName = "config.toml"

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

// Changed settings are written in full, never as `{ ...settings, ui }`: the native build has to
// know the order of their keys.
function withUi(settings: Settings, mouse: boolean, theme: string, nullText: string): Settings {
  return {
    ui: { mouse, theme, nullText },
    theme: settings.theme,
    keys: settings.keys,
    editor: settings.editor,
    grid: settings.grid,
  }
}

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
        ? withUi(settings, value, settings.ui.theme, settings.ui.nullText)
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
      isFilled(value)
        ? withUi(settings, settings.ui.mouse, value, settings.ui.nullText)
        : undefined,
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
        ? withUi(settings, settings.ui.mouse, settings.ui.theme, value)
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
      isFilled(value)
        ? {
            ui: settings.ui,
            theme: settings.theme,
            keys: settings.keys,
            editor: { command: value },
            grid: settings.grid,
          }
        : undefined,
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
        ? {
            ui: settings.ui,
            theme: settings.theme,
            keys: settings.keys,
            editor: settings.editor,
            grid: { windowSize: value },
          }
        : undefined,
  },
]

const sections = ["ui", "theme", "keys", "editor", "grid"]

/**
 * Reads the settings of both scopes. A repository value replaces the user value of the same key.
 * It never throws because of a file: a missing one is normal, and anything wrong in the others is
 * listed in `problems`.
 */
export function loadSettings(locations: ConfigLocations): Loaded<Settings> {
  const problems: ConfigProblem[] = []
  let settings = readScope(defaultSettings, locations.user, "user", problems)
  if (locations.repo !== undefined) {
    settings = readScope(settings, locations.repo, "repo", problems)
  }
  return { value: settings, problems }
}

function readScope(
  settings: Settings,
  directory: string,
  scope: Scope,
  problems: ConfigProblem[],
): Settings {
  const file = join(directory, settingsFileName)
  const table = readTable(file, problems)
  return table === undefined ? settings : new Reader(settings, file, scope, problems).read(table)
}

function readTable(file: string, problems: ConfigProblem[]): TomlTable | undefined {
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
  private readonly scope: Scope
  private readonly problems: ConfigProblem[]

  constructor(settings: Settings, file: string, scope: Scope, problems: ConfigProblem[]) {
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
      if (definition.userOnly && this.scope === "repo") {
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
    const { ui, keys, editor, grid } = this.settings
    this.settings = { ui, theme, keys, editor, grid }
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
    const { ui, theme, editor, grid } = this.settings
    const ordered = [
      ...all.filter((override) => override.context === null),
      ...all.filter((override) => override.context !== null),
    ]
    this.settings = { ui, theme, keys: ordered, editor, grid }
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
  const items = value instanceof TomlList ? value.items : [value]
  const sequences: string[] = []
  for (const item of items) {
    if (!isFilled(item)) {
      return undefined
    }
    sequences.push(item)
  }
  return sequences
}
