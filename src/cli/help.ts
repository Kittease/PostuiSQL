import {
  type ArgumentDefinition,
  type CommandDefinition,
  type FlagDefinition,
  globalFlags,
  rootFlags,
} from "./definition.ts"
import { exitCodeMeanings } from "./errors.ts"

/** What is written on the command line, and what it means. */
export type Entry = readonly [term: string, description: string]

/** A title and its entries, with the descriptions aligned. */
function section(title: string, entries: readonly Entry[]): string {
  if (entries.length === 0) {
    return ""
  }
  const width = Math.max(...entries.map(([term]) => term.length))
  const lines = entries.map(([term, description]) => `  ${term.padEnd(width)}  ${description}`)
  return `\n${title}:\n${lines.join("\n")}\n`
}

/** An argument as it is written in the usage. */
export function argumentTerm(argument: ArgumentDefinition): string {
  return argument.optional === true ? `[${argument.name}]` : `<${argument.name}>`
}

function flagTerm(flag: FlagDefinition): string {
  return flag.value === undefined ? `--${flag.name}` : `--${flag.name} <${flag.value}>`
}

/** A flag with its value, and everything to know about it. */
export function flagEntry(flag: FlagDefinition): Entry {
  const short = flag.short === undefined ? "" : `-${flag.short}, `
  const choices = flag.choices === undefined ? "" : `. One of: ${flag.choices.join(", ")}`
  const repeatable = flag.repeatable === true ? ". Can be repeated" : ""
  const required = flag.required === true ? ". Required" : ""
  return [short + flagTerm(flag), flag.description + choices + repeatable + required]
}

function commandEntry(command: CommandDefinition): Entry {
  return [[command.name, ...(command.arguments ?? []).map(argumentTerm)].join(" "), command.summary]
}

/** The command line of a command, with its arguments and its own flags. */
export function usage(command: CommandDefinition): string {
  const parts = ["postuisql", command.name, ...(command.arguments ?? []).map(argumentTerm)]
  for (const flag of command.flags ?? []) {
    const term = flag.required === true ? flagTerm(flag) : `[${flagTerm(flag)}]`
    parts.push(flag.repeatable === true ? `${term}...` : term)
  }
  return parts.join(" ")
}

/** The help of one command. */
export function commandHelp(command: CommandDefinition): string {
  const examples = (command.examples ?? []).map(({ command: line }) => `  ${line}\n`)
  return [
    `${command.summary}.\n\nUsage:\n  ${usage(command)}\n`,
    section(
      "Arguments",
      (command.arguments ?? []).map((argument) => [argumentTerm(argument), argument.description]),
    ),
    section("Flags", (command.flags ?? []).map(flagEntry)),
    section("Flags of every command", globalFlags.map(flagEntry)),
    section(
      "Output (JSON keys and column names)",
      (command.output ?? []).map((key) => [key.name, key.description]),
    ),
    examples.length === 0 ? "" : `\nExamples:\n${examples.join("")}`,
  ].join("")
}

/** The help of a group of commands, such as `profiles`. */
function groupHelp(topic: string, commands: readonly CommandDefinition[]): string {
  return [
    `Usage:\n  postuisql ${topic} <command>\n`,
    section("Commands", commands.map(commandEntry)),
    section("Flags of every command", globalFlags.map(flagEntry)),
    `\nRun postuisql ${topic} <command> --help for the flags and the output of a command.\n`,
  ].join("")
}

/** The help of the whole program. */
function rootHelp(commands: readonly CommandDefinition[]): string {
  return [
    "PostuiSQL is a PostgreSQL client for the terminal. It opens MySQL, MariaDB and SQLite too.\n\n",
    "Usage:\n  postuisql [profile | url | file]  open the interface\n  postuisql <command>               run a command\n",
    section("Commands", commands.map(commandEntry)),
    section("Flags", [...rootFlags, ...globalFlags].map(flagEntry)),
    section("Exit codes", exitCodeMeanings),
    "\nData goes to stdout. Errors and notices go to stderr.\n",
    "Run postuisql <command> --help for the flags and the output of a command.\n",
  ].join("")
}

/** The help for the first words of a command line: a command, a group, or everything when empty. */
export function helpFor(topic: string, commands: readonly CommandDefinition[]): string {
  const command = commands.find((candidate) => candidate.name === topic)
  if (command !== undefined) {
    return commandHelp(command)
  }
  return topic === ""
    ? rootHelp(commands)
    : groupHelp(
        topic,
        commands.filter((candidate) => candidate.name.startsWith(`${topic} `)),
      )
}
