import { type AdminQuery, type SizeQueries, targetOf } from "../../core/index.ts"
import { engineOf } from "../../engines/index.ts"
import { type Column, ownColumn } from "../../io/rows.ts"
import type { CommandContext } from "../context.ts"
import type { Command } from "../definition.ts"
import { CliError, exitCodes } from "../errors.ts"
import { findProfile, withConnection } from "../profile.ts"
import { flagWording, type QueryOutput, runStatement } from "../query.ts"
import { textColumns } from "../rows.ts"

/** What the rows have, whatever is listed and whatever the engine knows. */
const sizeColumns: readonly Column[] = [
  ...textColumns("schema", "name", "table"),
  ownColumn("data_bytes", "whole-number"),
  ownColumn("index_bytes", "whole-number"),
  ownColumn("total_bytes", "whole-number"),
  ownColumn("estimated_rows", "whole-number"),
]

function queryFor(sizes: SizeQueries, listed: string | undefined): AdminQuery {
  if (listed === "indexes") {
    return sizes.indexes
  }
  return listed === "databases" ? sizes.databases : sizes.tables
}

/**
 * Prints the columns of `sizeColumns`, found by their name in the result: an engine leaves out those
 * that it does not know, and adds some of its own.
 */
function sizeRows(context: CommandContext): QueryOutput["rows"] {
  return (columns) => {
    const places = sizeColumns.map(({ name }) =>
      columns.findIndex((column) => column.name === name),
    )
    const rows = context.rows(sizeColumns)
    return {
      row: (values) =>
        rows.row(places.map((place) => (place < 0 ? null : (values[place] ?? null)))),
      end: rows.end,
    }
  }
}

/** `postuisql schema sizes`: what `:sizes` lists, for scripts. */
const schemaSizesCommand: Command = {
  name: "schema sizes",
  brief: true,
  summary: "List the tables, the indexes or the databases with their size, the largest first",
  arguments: [{ name: "profile", description: "The name of a saved profile" }],
  flags: [
    {
      name: "of",
      value: "tables|indexes|databases",
      choices: ["tables", "indexes", "databases"],
      description: "What to list (default: tables)",
    },
  ],
  output: [
    { name: "schema", description: "The schema it is in, or null for a database" },
    { name: "name", description: "Its name, or the path of a database that is a file" },
    { name: "table", description: "The table of an index, or null for anything else" },
    {
      name: "data_bytes",
      description: "The size of the rows, or null when only the total is known",
    },
    {
      name: "index_bytes",
      description: "The size of the indexes, or null when only the total is known",
    },
    {
      name: "total_bytes",
      description: "The whole size, or null for a database that the account may not connect to",
    },
    {
      name: "estimated_rows",
      description: "The estimate of the server for a table, or null when there is none",
    },
  ],
  examples: [
    {
      command: "postuisql schema sizes shop --of indexes --format csv | head -n 2",
      stdout: `schema,name,table,data_bytes,index_bytes,total_bytes,estimated_rows
audit,events_happened_at_idx,events,,,22487040,`,
    },
  ],
  run: async (context) => {
    const profile = await findProfile(context, context.input.required("profile"))
    const { sizes } = engineOf(targetOf(profile)).admin
    const { sql, missing } = queryFor(sizes, context.input.text("of"))
    if (sql === null) {
      throw new CliError(missing, exitCodes.refused)
    }
    const { format, note, summary, services } = context
    await withConnection(context, profile, (connection) =>
      runStatement(
        connection,
        profile,
        {
          sql,
          params: [],
          limit: undefined,
          write: false,
          wording: flagWording("this command can only read."),
        },
        { format, rows: sizeRows(context), note, summary, clock: services.clock },
      ),
    )
  },
}

/** The command about the room that things take. */
export const sizesCommands: readonly Command[] = [schemaSizesCommand]
