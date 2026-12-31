import { createFakeServices, type FakeServices } from "../core/fakes/index.ts"
import { postgresqlDialect } from "../engines/postgresql/dialect.ts"
import { type Column, toColumn } from "../engines/postgresql/exports.ts"
import type { RowWriter } from "../io/rows.ts"
import type { Command } from "./definition.ts"
import * as parameters from "./parameters.ts"
import * as rows from "./rows.ts"
import { runCli, type UiRequest } from "./run.ts"
import * as table from "./table.ts"

/** Columns of the type `text` of PostgreSQL. */
export function textColumns(...names: string[]): Column[] {
  return names.map((name) => ({ name, typeOid: 25 }))
}

/** `tableWriter` for columns with the types of PostgreSQL. */
export function tableWriter(
  columns: readonly Column[],
  options: table.TableWriterOptions = {},
): RowWriter {
  return table.tableWriter(columns.map(toColumn), options)
}

/** `printRows` for columns with the types of PostgreSQL. */
export function printRows(
  columns: readonly Column[],
  options: rows.RowPrinterOptions,
): rows.RowPrinter {
  return rows.printRows(columns.map(toColumn), options)
}

/** What a test changes in the process a command line runs in. */
export type TestProcess = {
  commands: readonly Command[]
  /** The width of the terminal on stdout and stderr. Leave it out when they are pipes or files. */
  terminal?: number
  /** Whether stderr is a terminal, when stdout is not one (default: `false`). */
  stderrTerminal?: boolean
  /** Whether stdin is a terminal (default: `false`). */
  stdinTerminal?: boolean
  /** What is sent to stdin. */
  stdin?: string
  env?: Record<string, string | undefined>
  /** The services of the command. By default, new fakes with the sample data. */
  services?: FakeServices
  /** Makes creating the services fail, as a wrong `--project-dir` does. */
  servicesError?: Error
  /** Replaces the writes to stdout. */
  write?: (text: string) => Promise<void>
}

/** Where stdout and stderr can go, and whether the count of rows and the time are then written. */
export const destinations: readonly {
  readonly name: string
  readonly process: Pick<TestProcess, "terminal" | "stderrTerminal" | "env">
  readonly isSummarized: boolean
}[] = [
  { name: "a terminal", process: { terminal: 120, env: { NO_COLOR: "1" } }, isSummarized: true },
  { name: "a pipe, in a terminal", process: { stderrTerminal: true }, isSummarized: false },
  { name: "a file, without a terminal", process: {}, isSummarized: false },
]

/** Runs a command line in memory and returns what it printed. */
export async function runInMemory(argv: readonly string[], options: TestProcess) {
  let stdout = ""
  let stderr = ""
  const opened: UiRequest[] = []
  const terminal = options.terminal !== undefined
  const services = options.services ?? createFakeServices()
  const status = await runCli(argv, {
    services: () => {
      if (options.servicesError !== undefined) {
        throw options.servicesError
      }
      return {
        config: services.config,
        secrets: services.secrets,
        connections: services.connections,
        catalog: services.catalog,
        clock: services.clock,
        files: { readText: (path) => services.files.readText(path) },
      }
    },
    commands: options.commands,
    io: {
      stdout: {
        write:
          options.write ??
          (async (text) => {
            stdout += text
          }),
        terminal,
        columns: options.terminal,
      },
      stderr: {
        write: async (text) => {
          stderr += text
        },
        terminal: terminal || options.stderrTerminal === true,
        columns: options.terminal,
      },
      stdinTerminal: options.stdinTerminal ?? false,
      readStdin: async () => options.stdin ?? "",
      env: options.env ?? {},
    },
    openUi: async (request) => {
      opened.push(request)
    },
  })
  return { status, stdout, stderr, opened }
}

/** Adds defaults to the values of the parameters of a statement of PostgreSQL. */
export function withDefaults(
  sql: string,
  given: readonly string[],
  defaults: readonly parameters.ParameterDefault[],
): string[] {
  return parameters.withDefaults(sql, given, defaults, postgresqlDialect)
}
