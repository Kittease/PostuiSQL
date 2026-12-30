import { resolve } from "node:path"
import type { CommandContext } from "../context.ts"
import type { Command } from "../definition.ts"
import { usageError } from "../errors.ts"
import { findProfile } from "../profile.ts"
import { flagWording, runQuery } from "../query.ts"

/** Stands for stdin, as an argument or as the value of `--file`. */
const stdin = "-"

/** `postuisql query`: runs one statement, which can only read unless `--write` is given. */
const queryCommand: Command = {
  name: "query",
  summary: "Run one SQL statement and print its rows. It can only read, unless --write is given",
  arguments: [
    { name: "profile", description: "The name of a saved profile" },
    {
      name: "sql",
      optional: true,
      description: "The statement, or - to read it from stdin. Its parameters are written :name",
    },
  ],
  flags: [
    {
      name: "file",
      value: "path",
      description: "Read the statement from a file, or from stdin: -",
    },
    {
      name: "param",
      value: "name=value",
      repeatable: true,
      description: "The value of the parameter :name, sent apart from the SQL",
    },
    {
      name: "limit",
      value: "n",
      integer: true,
      description: "Stop after this many rows. It does not limit what a statement writes",
    },
    {
      name: "write",
      description: "Let the statement write, and commit it. Refused on a read-only profile",
    },
  ],
  examples: [
    'postuisql query shop "SELECT * FROM orders" --limit 10',
    'postuisql query shop "SELECT * FROM orders WHERE id = :id" --param id=42 --format json',
    "postuisql query shop --file report.sql --format csv > report.csv",
    "postuisql query shop \"UPDATE orders SET status = 'paid' WHERE id = 42\" --write",
  ],
  run: async (context) => {
    const { input } = context
    const profile = await findProfile(context, input.required("profile"))
    await runQuery(context, profile, {
      sql: await readSql(context),
      params: input.list("param"),
      limit: input.integer("limit"),
      write: input.has("write"),
      wording: flagWording("queries can only read by default. Add --write to run it."),
    })
  },
}

/** The command of this file. */
export const queryCommands: readonly Command[] = [queryCommand]

async function readSql({ input, services, readStdin }: CommandContext): Promise<string> {
  const sql = input.text("sql")
  const file = input.text("file")
  if (sql !== undefined && file !== undefined) {
    throw usageError("Give the SQL either after the profile or with --file, not both.")
  }
  if (sql === stdin || file === stdin) {
    return readStdin()
  }
  if (sql !== undefined) {
    return sql
  }
  if (file === undefined) {
    throw usageError(
      "There is no SQL to run. Write it after the profile, or give --file <path>, or - to read it from stdin.",
    )
  }
  const text = await services.files.readText(resolve(file))
  if (text === null) {
    throw usageError(`There is no file ${file}. Check the path given to --file.`)
  }
  return text
}
