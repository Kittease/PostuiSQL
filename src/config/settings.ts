// The settings of `config.toml`: the user file, then the repository file, over the defaults.
//
// A mistake in a file never stops the app. It is reported, and the value it concerns is ignored.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  type ConfigProblem,
  defaultSettings,
  isLayoutName,
  type Loaded,
  PanelLayoutError,
  parsePanelLayout,
  type Scope,
  type SettingDefinition,
  type Settings,
  settingDefinitions,
  withNamedLayout,
  withThemeColor,
} from "../core/index.ts"
import type { ConfigLocations } from "./paths.ts"
import { formatKey, isTable } from "./toml/format.ts"
import { lineOfKey } from "./toml/locate.ts"
import {
  nodeValue,
  parseTomlTree,
  type TableNode,
  TomlError,
  TomlList,
  type TomlTable,
  type TomlValue,
  withoutMark,
} from "./toml/parse.ts"

/** The name of the settings file in each configuration directory. */
export const settingsFileName = "config.toml"

const sections = ["ui", "theme", "keys", "editor", "grid", "layout"]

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
  const source = readSource(file, problems)
  return source === null ? settings : new Reader(settings, file, scope, problems, source).read()
}

/** The text of a file, and what it says. */
interface Source {
  readonly text: string
  readonly tree: TableNode
}

/** Null when there is no file, or when it cannot be read, which is then a problem. */
function readSource(file: string, problems: ConfigProblem[]): Source | null {
  let text: string
  try {
    text = withoutMark(readFileSync(file, "utf8"))
  } catch (error) {
    if (!isMissing(error)) {
      const reason = error instanceof Error ? error.message : String(error)
      const message = `Could not read ${file}, so its settings are ignored: ${reason}`
      problems.push({ file, line: null, key: null, message })
    }
    return null
  }
  try {
    return { text, tree: parseTomlTree(text, file) }
  } catch (error) {
    if (!(error instanceof TomlError)) {
      throw error
    }
    const message = `${error.message} The settings of this file are ignored until it is fixed.`
    problems.push({ file, line: error.line, key: null, message })
    return null
  }
}

/** Tells whether reading failed because there is no such file. */
function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT"
}

function isFilled(value: TomlValue): value is string {
  return typeof value === "string" && value.trim() !== ""
}

/** The values a setting accepts, as they are written in a file: text needs quotes there. */
function expectedInFile({ defaultValue, expected }: SettingDefinition): string {
  const isText = defaultValue === null || typeof defaultValue === "string"
  return isText ? `${expected} in quotes` : expected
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
  private readonly source: Source

  constructor(
    settings: Settings,
    file: string,
    scope: Scope,
    problems: ConfigProblem[],
    source: Source,
  ) {
    this.settings = settings
    this.file = file
    this.scope = scope
    this.problems = problems
    this.source = source
  }

  read(): Settings {
    const table = nodeValue(this.source.tree)
    for (const [section, content] of Object.entries(isTable(table) ? table : {})) {
      if (!sections.includes(section)) {
        this.report([section], `is not known. The sections are ${sections.join(", ")}`)
      } else if (!isTable(content)) {
        this.report([section], `must be a section that starts with [${section}]`)
      } else if (section === "theme") {
        this.eachValue([section], content, (path, value) => this.themeOverride(path, value))
      } else if (section === "keys") {
        this.eachValue([section], content, (path, value) => this.keyOverride(path, value))
      } else if (section === "layout") {
        for (const [name, value] of Object.entries(content)) {
          this.namedLayout(name, value)
        }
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
      const changed =
        value instanceof TomlList || isTable(value)
          ? undefined
          : definition.apply(this.settings, value)
      if (changed === undefined) {
        this.report([section, name], `must be ${expectedInFile(definition)}`)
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
    this.settings = withThemeColor(this.settings, token, value, this.file)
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
    const { ui, theme, editor, grid, layout } = this.settings
    const ordered = [
      ...all.filter((override) => override.context === null),
      ...all.filter((override) => override.context !== null),
    ]
    this.settings = { ui, theme, keys: ordered, editor, grid, layout }
  }

  private namedLayout(name: string, value: TomlValue): void {
    if (name === "reset") {
      this.reportLayout(name, " cannot be a name, because :layout reset forgets what you changed.")
    } else if (!isLayoutName(name)) {
      this.reportLayout(
        name,
        " is not a name for a layout. Start with a letter, then use letters, digits, - and _ only.",
      )
    } else if (typeof value !== "string") {
      this.reportLayout(name, ' must be a layout in quotes, such as "5 | 6".')
    } else {
      try {
        this.settings = withNamedLayout(this.settings, name, parsePanelLayout(value))
      } catch (error) {
        if (!(error instanceof PanelLayoutError)) {
          throw error
        }
        this.reportLayout(name, `: ${error.message}`)
      }
    }
  }

  /** Reports a layout with its line. `reason` follows its key, and ends with a period. */
  private reportLayout(name: string, reason: string): void {
    const { file, source } = this
    const path = ["layout", name]
    const [line, key] = [lineOfKey(source.text, source.tree, path), formatKey(path)]
    const place = line === null ? file : `${file}:${line}`
    this.problems.push({ file, line, key, message: `${place}: ${key}${reason} It is ignored.` })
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
