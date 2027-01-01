import { themeNames } from "../core/index.ts"
import type { CommandContext } from "./context.ts"
import type { ExitCode } from "./errors.ts"

/** A `--flag` of a command. Without `value` it is a switch that is on when given. */
export type FlagDefinition = {
  /** The name without its dashes. */
  name: string
  /** One letter that works with a single dash, such as `h` for `-h`. */
  short?: string
  /** What the value stands for in the help, such as `path` in `--file <path>`. */
  value?: string
  /** The only values accepted. */
  choices?: readonly string[]
  /** The value must be a whole number, zero or more. */
  integer?: boolean
  /** The command cannot run without it. */
  required?: boolean
  /** The flag can be given several times and keeps every value. */
  repeatable?: boolean
  /** One line for the help. */
  description: string
}

/** A positional argument of a command. Optional arguments come after the required ones. */
export type ArgumentDefinition = {
  name: string
  optional?: boolean
  /** One line for the help. */
  description: string
}

/** A column of the rows a command prints: a table heading, a CSV heading and a JSON key. */
export type OutputKey = {
  name: string
  /** One line for the help. */
  description: string
}

/**
 * A command line with what it answers on the sample files of the guide (`src/cli/guide.ts`) and the
 * development database. `test/agent-guide.int.test.ts` runs every example of the guide and compares.
 */
export type CommandExample = {
  /** One line for a POSIX shell. */
  command: string
  /** What it prints on stdout, without the last line break. Empty when it prints nothing. */
  stdout: string
  /**
   * What it prints on stderr when stdout is a terminal, written like `stdout`. The test accepts any
   * duration.
   */
  stderr?: string
  /** The exit code, when it is not 0. */
  status?: ExitCode
}

/** Everything the parser, the help and the documentation need to know about a command. */
export type CommandDefinition = {
  /** The words that call it, such as `profiles list`. */
  name: string
  /** One line for the list of commands. */
  summary: string
  arguments?: readonly ArgumentDefinition[]
  flags?: readonly FlagDefinition[]
  /**
   * The keys of each row, in order. They are a promise to scripts: add keys, never rename or
   * remove one. Leave it out when the keys depend on the input, as for a query.
   */
  output?: readonly OutputKey[]
  /** Shown in the help, and in the guide with their answers. They all succeed. */
  examples?: readonly CommandExample[]
  /**
   * Keeps the command short in the guide, which has few lines left: its usage and the names of its
   * keys, on one line. The arguments, the flags, the keys and the examples are then only in its
   * `--help`, so its usage has to say what a flag accepts.
   */
  brief?: boolean
}

/** A command: its definition and what it does. */
export type Command = CommandDefinition & {
  /** Does the work. Throw a `CliError` to end with a message and an exit code. */
  run: (context: CommandContext) => Promise<void>
}

/** The flags every command takes. */
export const globalFlags: readonly FlagDefinition[] = [
  {
    name: "format",
    value: "format",
    choices: ["table", "json", "csv"],
    description: "How to print the data (default: table)",
  },
  { name: "no-color", description: "Print without colors" },
  {
    name: "project-dir",
    value: "path",
    description: "Use the .postuisql directory of this folder",
  },
  { name: "help", short: "h", description: "Print this help" },
]

/** The flags accepted only without a command. */
export const rootFlags: readonly FlagDefinition[] = [
  { name: "demo", description: "Open the interface on sample data, without a server" },
  {
    name: "theme",
    value: "name",
    choices: themeNames,
    description: "The colors of the interface (default: the theme of config.toml)",
  },
  { name: "version", description: "Print the version" },
]
