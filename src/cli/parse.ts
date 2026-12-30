import { type ThemeName, themeNames } from "../core/index.ts"
import {
  type CommandDefinition,
  type FlagDefinition,
  globalFlags,
  rootFlags,
} from "./definition.ts"
import { usageError } from "./errors.ts"
import type { Format } from "./rows.ts"
import { closest } from "./suggest.ts"

/** The arguments and flags given to a command, checked against its definition. */
export type Input = {
  /** The value of an argument or flag, or `undefined` when it was not given. */
  text: (name: string) => string | undefined
  /** The value of a required argument or flag. */
  required: (name: string) => string
  /** The value of an `integer` flag. */
  integer: (name: string) => number | undefined
  /** Every value of a `repeatable` flag, in order. */
  list: (name: string) => readonly string[]
  /** Whether a flag or an argument was given. */
  has: (name: string) => boolean
}

/** What the flags common to every command ask for. */
export type GlobalOptions = {
  format: Format
  /** `false` when `--no-color` was given. */
  color: boolean
  /** The value of `--project-dir`. */
  projectDir: string | undefined
}

/** What a command line asks for. */
export type Invocation =
  | { kind: "version" }
  /** `topic` is a command, the first words of several commands, or empty for the whole program. */
  | { kind: "help"; topic: string; options: GlobalOptions }
  /** Open the interface, on a profile name or a URL when `target` is given, or on sample data. */
  | {
      kind: "ui"
      target: string | undefined
      demo: boolean
      /** The value of `--theme`. */
      theme: ThemeName | undefined
      options: GlobalOptions
    }
  | { kind: "command"; name: string; input: Input; options: GlobalOptions }

function alternatives(values: readonly string[]): string {
  return values.length < 2
    ? values.join("")
    : `${values.slice(0, -1).join(", ")} or ${values[values.length - 1] ?? ""}`
}

function helpLine(topic: string): string {
  return topic === "" ? "postuisql --help" : `postuisql ${topic} --help`
}

function unknownFlag(typed: string, known: readonly FlagDefinition[], topic: string): Error {
  const name = typed.replace(/^-+/, "")
  const match = closest(
    name,
    known.map((flag) => flag.name),
  )
  const hint = match === undefined ? "" : ` Did you mean --${match}?`
  return usageError(`Unknown flag ${typed}.${hint} Run ${helpLine(topic)} to list the flags.`)
}

/** Whether a token is written like a flag. `-`, `-5` and SQL starting with a comment are not. */
function looksLikeFlag(token: string): boolean {
  if (!token.startsWith("-") || token === "-" || /^-\d/.test(token)) {
    return false
  }
  const name = token.split("=")[0] ?? ""
  return !/\s/.test(name)
}

function checkValue(flag: FlagDefinition, value: string): void {
  if (flag.choices !== undefined && !flag.choices.includes(value)) {
    const match = closest(value, flag.choices)
    const hint = match === undefined ? "" : ` Did you mean ${match}?`
    throw usageError(`--${flag.name} must be ${alternatives(flag.choices)}, not "${value}".${hint}`)
  }
  if (flag.integer === true && !(/^\d+$/.test(value) && Number.isSafeInteger(Number(value)))) {
    throw usageError(`--${flag.name} must be a whole number, not "${value}".`)
  }
}

/** Finds the words after `prefix` among the command names: `list` and `show` for `profiles`. */
export function nextWords(prefix: string, commands: readonly CommandDefinition[]): string[] {
  const start = prefix === "" ? "" : `${prefix} `
  const words: string[] = []
  for (const command of commands) {
    if (command.name.startsWith(start)) {
      const word = command.name.slice(start.length).split(" ")[0] ?? ""
      if (word !== "" && !words.includes(word)) {
        words.push(word)
      }
    }
  }
  return words
}

function createInput(definition: CommandDefinition, given: Map<string, string[]>): Input {
  const known = new Set<string>()
  for (const { name } of [...(definition.arguments ?? []), ...(definition.flags ?? [])]) {
    known.add(name)
  }
  function values(name: string): string[] {
    if (!known.has(name)) {
      throw new Error(`The command "${definition.name}" does not define "${name}".`)
    }
    return given.get(name) ?? []
  }
  function text(name: string): string | undefined {
    const all = values(name)
    return all[all.length - 1]
  }
  return {
    text,
    required: (name) => {
      const value = text(name)
      if (value === undefined) {
        throw new Error(`The command "${definition.name}" does not require "${name}".`)
      }
      return value
    },
    integer: (name) => {
      const value = text(name)
      return value === undefined ? undefined : Number(value)
    },
    list: values,
    has: (name) => values(name).length > 0,
  }
}

function assignArguments(
  definition: CommandDefinition,
  positionals: readonly string[],
  given: Map<string, string[]>,
): void {
  const expected = definition.arguments ?? []
  for (const [index, argument] of expected.entries()) {
    const value = positionals[index]
    if (value !== undefined) {
      given.set(argument.name, [value])
    } else if (argument.optional !== true) {
      throw usageError(
        `"${definition.name}" needs <${argument.name}>. Run ${helpLine(definition.name)} to see how to call it.`,
      )
    }
  }
  const extra = positionals[expected.length]
  if (extra !== undefined) {
    throw usageError(
      `Unexpected argument "${extra}" after "${definition.name}". Run ${helpLine(definition.name)} to see how to call it.`,
    )
  }
}

function checkRequiredFlags(definition: CommandDefinition, given: Map<string, string[]>): void {
  for (const flag of definition.flags ?? []) {
    if (flag.required === true && !given.has(flag.name)) {
      throw usageError(
        `"${definition.name}" needs --${flag.name} <${flag.value ?? "value"}>. Run ${helpLine(definition.name)} to see how to call it.`,
      )
    }
  }
}

/** The interface takes one target, so anything else without a command is a mistake to explain. */
function uiTarget(
  positionals: readonly string[],
  /** Whether the first word came after `--`, so it cannot be a misspelled command. */
  escaped: boolean,
  commands: readonly CommandDefinition[],
): string | undefined {
  const [first, second] = positionals
  if (first === undefined) {
    return undefined
  }
  const match = escaped ? undefined : closest(first, nextWords("", commands))
  if (second === undefined && match === undefined) {
    return first
  }
  const hint = match === undefined ? "" : ` Did you mean "${match}"?`
  const wayOut =
    second === undefined ? ` To open a profile with this name, run postuisql -- ${first}.` : ""
  throw usageError(
    `Unknown command "${first}".${hint}${wayOut} Run postuisql --help to list the commands.`,
  )
}

/**
 * Reads a command line. A first word that is not a command is a profile or a URL to open, unless
 * it is nearly the name of a command. After `--` nothing is read as a flag or a command.
 */
export function parse(argv: readonly string[], commands: readonly CommandDefinition[]): Invocation {
  let topic = ""
  let words = nextWords("", commands)
  let definition: CommandDefinition | undefined
  const positionals: string[] = []
  let escaped = false
  const given = new Map<string, string[]>()

  function knownFlags(): FlagDefinition[] {
    return [...globalFlags, ...(topic === "" ? rootFlags : (definition?.flags ?? []))]
  }

  let index = 0
  while (index < argv.length) {
    const token = argv[index] ?? ""
    index++
    if (token === "--") {
      escaped = positionals.length === 0
      positionals.push(...argv.slice(index))
      break
    }
    if (looksLikeFlag(token)) {
      const equals = token.indexOf("=")
      const typed = equals === -1 ? token : token.slice(0, equals)
      const flag = knownFlags().find(
        (candidate) =>
          typed === `--${candidate.name}` ||
          (candidate.short !== undefined && typed === `-${candidate.short}`),
      )
      if (flag === undefined) {
        throw unknownFlag(typed, knownFlags(), topic)
      }
      let value = equals === -1 ? undefined : token.slice(equals + 1)
      if (flag.value === undefined) {
        if (value !== undefined) {
          throw usageError(`--${flag.name} does not take a value.`)
        }
        value = ""
      } else if (value === undefined) {
        value = argv[index]
        if (value === undefined || looksLikeFlag(value) || value === "--") {
          throw usageError(
            `--${flag.name} needs a value: --${flag.name} <${flag.value}>. If the value starts with a dash, write --${flag.name}=<${flag.value}>.`,
          )
        }
        index++
      }
      if (flag.value !== undefined) {
        checkValue(flag, value)
      }
      const previous = flag.repeatable === true ? (given.get(flag.name) ?? []) : []
      given.set(flag.name, [...previous, value])
      continue
    }
    if (definition === undefined && positionals.length === 0 && words.includes(token)) {
      topic = topic === "" ? token : `${topic} ${token}`
      definition = commands.find((command) => command.name === topic)
      words = nextWords(topic, commands)
      continue
    }
    positionals.push(token)
  }

  const format = given.get("format")?.[0]
  const options: GlobalOptions = {
    format: format === "json" || format === "csv" ? format : "table",
    color: !given.has("no-color"),
    projectDir: given.get("project-dir")?.[0],
  }
  if (definition !== undefined) {
    if (given.has("help")) {
      return { kind: "help", topic, options }
    }
    assignArguments(definition, positionals, given)
    checkRequiredFlags(definition, given)
    return { kind: "command", name: topic, input: createInput(definition, given), options }
  }
  if (topic !== "") {
    const [first] = positionals
    if (first !== undefined) {
      const match = closest(first, words)
      const hint = match === undefined ? "" : ` Did you mean "${topic} ${match}"?`
      throw usageError(
        `Unknown command "${topic} ${first}".${hint} Run ${helpLine(topic)} to list the commands.`,
      )
    }
    if (given.has("help")) {
      return { kind: "help", topic, options }
    }
    throw usageError(`"${topic}" needs a command: ${alternatives(words)}.`)
  }
  const target = uiTarget(positionals, escaped, commands)
  if (given.has("help")) {
    return { kind: "help", topic, options }
  }
  if (given.has("version")) {
    return { kind: "version" }
  }
  const demo = given.has("demo")
  if (demo && target !== undefined) {
    throw usageError(`--demo opens sample data, not "${target}". Remove one of them.`)
  }
  const name = given.get("theme")?.[0]
  const theme = themeNames.find((candidate) => candidate === name)
  return { kind: "ui", target, demo, theme, options }
}
