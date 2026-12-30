import type { Column } from "../io/rows.ts"
import type { CommandDefinition } from "./definition.ts"
import type { Input } from "./parse.ts"
import type { RowPrinter } from "./rows.ts"

/** What a command receives to do its work. */
export type CommandContext = {
  input: Input
  /** The value of `--project-dir`. */
  projectDir: string | undefined
  /**
   * Whether a question can be asked: stdin and stdout are both terminals. When it is `false`, never
   * wait for an answer: throw a `CliError` that says how to give it on the command line.
   */
  interactive: boolean
  /** Starts the rows of the result on stdout, in the format the user asked for. */
  rows: (columns: readonly Column[]) => RowPrinter
  /** Writes text that is the result itself, such as a document, on stdout. */
  print: (text: string) => Promise<void>
  /** Writes a line that is not data, such as a notice or a duration, on stderr. */
  note: (line: string) => Promise<void>
  /** Every registered command. */
  commands: readonly CommandDefinition[]
}
