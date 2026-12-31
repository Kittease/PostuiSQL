import { type ThemeName, visible } from "../core/index.ts"
import { version } from "../version.ts"
import type { CliServices, CommandContext } from "./context.ts"
import type { Command } from "./definition.ts"
import { exitCodeOf, exitCodes, usageError } from "./errors.ts"
import { helpFor } from "./help.ts"
import { type CliIo, OutputClosed, type TextOutput } from "./io.ts"
import { type GlobalOptions, type Input, parse } from "./parse.ts"
import { printRows } from "./rows.ts"

/** What the interface is opened with. */
export type UiRequest = {
  /** A profile name or a URL. */
  target: string | undefined
  /** Whether to open sample data in memory instead of a server. */
  demo: boolean
  /** The theme asked for with `--theme`. */
  theme: ThemeName | undefined
  /** The value of `--project-dir`. */
  projectDir: string | undefined
  /** `false` when `--no-color` was given. */
  color: boolean
}

/** What the command line needs from the rest of the program. */
export type CliOptions = {
  io: CliIo
  commands: readonly Command[]
  /**
   * Creates the services of a command, before it runs. Throws when `projectDir`, the value of
   * `--project-dir`, cannot be used.
   */
  services: (projectDir: string | undefined) => CliServices
  /** Opens the interface and resolves when it closes. Only called on a terminal. */
  openUi: (request: UiRequest) => Promise<void>
}

/** Colors need a terminal and can be turned off with `--no-color`, `NO_COLOR` or `TERM=dumb`. */
function usesColor(output: TextOutput, io: CliIo, wanted: boolean): boolean {
  return wanted && output.terminal && (io.env.NO_COLOR ?? "") === "" && io.env.TERM !== "dumb"
}

/** Whether a person can answer. Without one, nothing may wait for a key. */
function isInteractive(io: CliIo): boolean {
  return io.stdinTerminal && io.stdout.terminal
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Hides the password of a connection URL or string that an error message repeats. */
function withoutPasswords(message: string): string {
  return message
    .replace(/(:\/\/[^\s:@/]*:)\S*@/g, "$1***@")
    .replace(/(password\s*=\s*)('(?:[^'\\]|\\.)*'|[^\s&"]+)/gi, "$1***")
}

/** Text for stderr. It may repeat names chosen by others, which must not drive the terminal. */
function plain(text: string): string {
  return text.split("\n").map(visible).join("\n")
}

function openServices(projectDir: string | undefined, { services }: CliOptions): CliServices {
  try {
    return services(projectDir)
  } catch (error) {
    throw usageError(messageOf(error))
  }
}

function createContext(input: Input, options: GlobalOptions, cli: CliOptions): CommandContext {
  const { io, commands } = cli
  const note = (line: string) => io.stderr.write(`${plain(line)}\n`)
  return {
    input,
    services: openServices(options.projectDir, cli),
    format: options.format,
    interactive: isInteractive(io),
    readStdin: io.readStdin,
    rows: (columns) =>
      printRows(columns, {
        format: options.format,
        write: io.stdout.write,
        width: io.stdout.terminal ? io.stdout.columns : undefined,
        color: usesColor(io.stdout, io, options.color),
      }),
    print: io.stdout.write,
    note,
    summary: async (line) => {
      if (io.stdout.terminal) {
        await note(line)
      }
    },
    commands,
  }
}

async function dispatch(argv: readonly string[], cli: CliOptions): Promise<void> {
  const { io, commands, openUi } = cli
  const invocation = parse(argv, commands)
  if (invocation.kind === "version") {
    await io.stdout.write(`${version}\n`)
  } else if (invocation.kind === "help") {
    await io.stdout.write(helpFor(invocation.topic, commands))
  } else if (invocation.kind === "ui") {
    const { target, demo, theme, options } = invocation
    if (!isInteractive(io)) {
      const start = target === undefined ? "The" : `"${target}" is not a command, and the`
      throw usageError(
        `${start} interface needs a terminal. Run postuisql --help to list the commands that work without one.`,
      )
    }
    if (io.env.TERM === "dumb") {
      throw usageError(
        "The interface cannot be drawn in this terminal: TERM is dumb. Set TERM to the name of your terminal, such as xterm-256color.",
      )
    }
    await openUi({ target, demo, theme, projectDir: options.projectDir, color: options.color })
  } else {
    const command = commands.find((candidate) => candidate.name === invocation.name)
    await command?.run(createContext(invocation.input, invocation.options, cli))
  }
}

/** Runs a command line, reports its errors on stderr and returns the exit code. */
export async function runCli(argv: readonly string[], cli: CliOptions): Promise<number> {
  try {
    await dispatch(argv, cli)
    return exitCodes.ok
  } catch (error) {
    if (error instanceof OutputClosed) {
      return exitCodes.ok
    }
    const { io } = cli
    const label = usesColor(io.stderr, io, !argv.includes("--no-color"))
      ? "\x1b[31merror:\x1b[0m"
      : "error:"
    await io.stderr.write(`${label} ${plain(withoutPasswords(messageOf(error)))}\n`)
    return exitCodeOf(error)
  }
}
