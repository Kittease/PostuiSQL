import { readStdinText } from "../config/text-files.ts"

/** Where a command writes text. */
export type TextOutput = {
  /** Writes text and resolves when the stream has taken it, so a slow reader slows the command. */
  write: (text: string) => Promise<void>
  /** Whether a person reads it on a terminal. */
  terminal: boolean
  /** The width of the terminal, when there is one and it is known. */
  columns: number | undefined
}

/** The streams and the environment of the process, replaced by memory in tests. */
export type CliIo = {
  stdout: TextOutput
  stderr: TextOutput
  /** Whether stdin is a terminal. */
  stdinTerminal: boolean
  /** Reads stdin to its end, as text. */
  readStdin: () => Promise<string>
  env: Record<string, string | undefined>
}

/** The reader of stdout stopped early, as `| head` does. There is nobody left to write for. */
export class OutputClosed extends Error {
  constructor() {
    super("The reader of the output closed it.")
    this.name = "OutputClosed"
  }
}

function textOutput(
  stream: NodeJS.WriteStream,
  onError: (error: NodeJS.ErrnoException, reject: (reason: Error) => void) => void,
): TextOutput {
  // Without a listener a closed pipe would crash the process. The failed write reports it.
  stream.on("error", () => {})
  return {
    write: (text) =>
      new Promise((resolve, reject) => {
        stream.write(text, (error) => {
          if (error) {
            onError(error, reject)
          }
          resolve()
        })
      }),
    terminal: stream.isTTY === true,
    columns: stream.isTTY === true && stream.columns > 0 ? stream.columns : undefined,
  }
}

/** The streams of this process. */
export function processIo(): CliIo {
  return {
    stdout: textOutput(process.stdout, (error, reject) => {
      reject(error.code === "EPIPE" ? new OutputClosed() : error)
    }),
    stderr: textOutput(process.stderr, () => {
      // A notice nobody can read must not stop the command.
    }),
    stdinTerminal: process.stdin.isTTY === true,
    readStdin: async () => readStdinText(),
    env: process.env,
  }
}
