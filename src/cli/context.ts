import type {
  CatalogService,
  Clock,
  ConfigService,
  ConnectionService,
  SecretService,
  TextFiles,
} from "../core/index.ts"
import type { Column } from "../io/rows.ts"
import type { CommandDefinition } from "./definition.ts"
import type { Input } from "./parse.ts"
import type { Format, RowPrinter } from "./rows.ts"

/** The part of `Services` that commands use. A command that needs another one adds it here. */
export interface CliServices {
  readonly config: ConfigService
  readonly secrets: SecretService
  readonly connections: ConnectionService
  readonly catalog: CatalogService
  readonly clock: Clock
  readonly files: TextFiles
}

/** What a command receives to do its work. */
export type CommandContext = {
  input: Input
  /** Reaches the files, the keychain and the server, with the repository of `--project-dir`. */
  services: CliServices
  /**
   * The value of `--format`. Only for a command that lays out its table by itself: `rows` already
   * follows it.
   */
  format: Format
  /**
   * Whether a question can be asked: stdin and stdout are both terminals. When it is `false`, never
   * wait for an answer: throw a `CliError` that says how to give it on the command line.
   */
  interactive: boolean
  /** Reads stdin to its end. Only for a command line that asks for it. */
  readStdin: () => Promise<string>
  /** Starts the rows of the result on stdout, in the format the user asked for. */
  rows: (columns: readonly Column[]) => RowPrinter
  /** Writes text that is the result itself, such as a document, on stdout. */
  print: (text: string) => Promise<void>
  /** Writes a line that is not data, such as a notice or a warning, on stderr. */
  note: (line: string) => Promise<void>
  /**
   * Writes what a command that worked did, such as its count of rows and its time, on stderr. Only
   * when stdout is a terminal: in a pipe or a file, the data is the whole answer.
   */
  summary: (line: string) => Promise<void>
  /** Every registered command. */
  commands: readonly CommandDefinition[]
}
