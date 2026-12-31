// Runs the blocks of a report and prints the rows of each one.
import {
  type Connection,
  ConnectionError,
  type Profile,
  RefusedError,
  type ReportBlock,
  ServerError,
  visible,
} from "../core/index.ts"
import { ownColumn, type Row } from "../io/rows.ts"
import type { CommandContext } from "./context.ts"
import { CliError, exitCodes, usageError } from "./errors.ts"
import { type ParameterDefault, withDefaults } from "./parameters.ts"
import { dialectOf, withConnection } from "./profile.ts"
import { type QueryOutput, type QueryWording, runStatement } from "./query.ts"
import { type RowPrinter, textColumns } from "./rows.ts"

/** A block and what it runs. */
export interface RunnableBlock {
  readonly block: ReportBlock
  /** Null when its snippet cannot be used. */
  readonly sql: string | null
  /** Values for its parameters. The first one of a name counts. */
  readonly defaults: readonly ParameterDefault[]
}

/** Prints the blocks one after the other, in one document. */
interface BlockPrinter {
  begin(): Promise<void>
  /** Starts a block. `rows` is then called at most once, and `endBlock` always. */
  startBlock(number: number, block: ReportBlock): Promise<void>
  readonly rows: QueryOutput["rows"]
  /** @param error what went wrong, or null. */
  endBlock(error: string | null): Promise<void>
  end(): Promise<void>
}

/**
 * Runs the blocks one by one, in the order of the file, on one connection. Each one has a read-only
 * transaction of its own, so a block that fails is marked and the next ones still run. The command
 * then ends with exit code 1.
 */
export async function runReport(
  context: CommandContext,
  profile: Profile,
  blocks: readonly RunnableBlock[],
): Promise<void> {
  await withConnection(context, profile, async (connection) => {
    const printer = printerFor(context)
    const failed: string[] = []
    await printer.begin()
    for (const [index, runnable] of blocks.entries()) {
      const label = nameOfBlock(index + 1, runnable.block)
      await printer.startBlock(index + 1, runnable.block)
      const error = await runBlock(context, connection, profile, runnable, label, printer)
      await printer.endBlock(error)
      if (error !== null) {
        failed.push(label)
        await context.note(`${label}: error: ${error}`)
      }
    }
    await printer.end()
    if (failed.length > 0) {
      throw new CliError(
        `${failed.length} of ${blocks.length} blocks failed: ${failed.join(", ")}.`,
        exitCodes.failure,
      )
    }
  })
}

/** Runs one block, and returns what went wrong with it. */
async function runBlock(
  context: CommandContext,
  connection: Connection,
  profile: Profile,
  { block, sql, defaults }: RunnableBlock,
  label: string,
  printer: BlockPrinter,
): Promise<string | null> {
  try {
    if (sql === null) {
      const name = block.source.kind === "snippet" ? block.source.name : ""
      throw usageError(`There is no usable snippet "${name}". Check the query of the block.`)
    }
    await runStatement(
      connection,
      profile,
      {
        sql,
        params: withDefaults(sql, [], defaults, dialectOf(profile)),
        limit: undefined,
        write: false,
        wording,
      },
      {
        format: context.format,
        rows: printer.rows,
        note: (line) => context.note(`${label}: ${line}`),
        summary: (line) => context.summary(`${label}: ${line}`),
        clock: context.services.clock,
      },
    )
    return null
  } catch (error) {
    // Anything else, such as a reader of stdout that left, also stops the other blocks.
    if (
      error instanceof CliError ||
      error instanceof ServerError ||
      error instanceof RefusedError ||
      error instanceof ConnectionError
    ) {
      return error.message
    }
    throw error
  }
}

const wording: QueryWording = {
  write: "a report can only read.",
  param: (name) => `The parameter ${name}`,
  addParam: (name) => `Add ${name} = "<value>" below [params] in the report.`,
}

function nameOfBlock(number: number, { title }: ReportBlock): string {
  return title.trim() === "" ? `Block ${number}` : `Block ${number} (${title.trim()})`
}

function printerFor(context: CommandContext): BlockPrinter {
  if (context.format === "json") {
    return jsonPrinter(context)
  }
  return context.format === "csv" ? csvPrinter(context) : tablePrinter(context)
}

/** One object per block, whose `rows` are those that `query` prints. */
function jsonPrinter(context: CommandContext): BlockPrinter {
  const rows = blockRows(context)
  let separator = ""
  return {
    begin: () => context.print("["),
    startBlock: async (number, { title, source, chart }) => {
      rows.reset()
      const members = [
        `"block":${number}`,
        `"title":${title === "" ? "null" : JSON.stringify(title)}`,
        `"snippet":${source.kind === "snippet" ? JSON.stringify(source.name) : "null"}`,
        `"type":${JSON.stringify(chart.type)}`,
      ]
      await context.print(`${separator}{${members.join(",")},"rows":`)
      separator = ",\n"
    },
    rows: rows.start,
    endBlock: async (error) => {
      if (error !== null && !(await rows.finish())) {
        await context.print("[]")
      }
      await context.print(`,"error":${error === null ? "null" : JSON.stringify(error)}}`)
    },
    end: () => context.print("]\n"),
  }
}

/** A title and a table per block. */
function tablePrinter(context: CommandContext): BlockPrinter {
  const rows = blockRows(context)
  let separator = ""
  return {
    begin: async () => {},
    startBlock: async (number, block) => {
      rows.reset()
      await context.print(`${separator}${visible(nameOfBlock(number, block))}:\n`)
      separator = "\n"
    },
    rows: rows.start,
    endBlock: async (error) => {
      if (error !== null) {
        await rows.finish()
        // The other lines are on stderr.
        await context.print(`error: ${visible(error.split("\n")[0] ?? "")}\n`)
      }
    },
    end: async () => {},
  }
}

/**
 * One line per value, because a CSV file has a single heading and the blocks have different
 * columns.
 */
function csvPrinter(context: CommandContext): BlockPrinter {
  const lines = context.rows([
    ownColumn("block", "whole-number"),
    ...textColumns("title"),
    ownColumn("row", "whole-number"),
    ...textColumns("column", "value"),
  ])
  let place: Row = []
  return {
    begin: async () => {},
    startBlock: async (number, { title }) => {
      place = [String(number), title === "" ? null : title]
    },
    rows: (columns) => {
      let row = 0
      return {
        row: async (values) => {
          row++
          for (const [index, column] of columns.entries()) {
            await lines.row([...place, String(row), column.name, values[index] ?? null])
          }
        },
        end: async () => {},
      }
    },
    endBlock: async () => {},
    end: () => lines.end(),
  }
}

/** The rows of a block, which an error can interrupt. */
interface BlockRows {
  /** Forgets the rows of the block before. */
  readonly reset: () => void
  readonly start: QueryOutput["rows"]
  /** Ends rows that were interrupted. Returns false when none was printed. */
  readonly finish: () => Promise<boolean>
}

function blockRows(context: CommandContext): BlockRows {
  let isPrinted = false
  let unfinished: RowPrinter | null = null
  return {
    reset: () => {
      isPrinted = false
      unfinished = null
    },
    start: (columns) => {
      const printer = context.rows(columns)
      return {
        row: (values) => {
          isPrinted = true
          unfinished = printer
          return printer.row(values)
        },
        end: () => {
          isPrinted = true
          unfinished = null
          return printer.end()
        },
      }
    },
    finish: async () => {
      await unfinished?.end()
      unfinished = null
      return isPrinted
    },
  }
}
