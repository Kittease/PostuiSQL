import { createFakeServices, type FakeServices } from "../core/fakes/index.ts"
import type { Command } from "./definition.ts"
import { runCli, type UiRequest } from "./run.ts"

/** What a test changes in the process a command line runs in. */
export type TestProcess = {
  commands: readonly Command[]
  /** The width of the terminal on stdout. Leave it out when stdout is a pipe. */
  terminal?: number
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
        terminal,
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
