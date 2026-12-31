import { resolve } from "node:path"
import type { CommandContext } from "../context.ts"
import type { Command } from "../definition.ts"
import { usageError } from "../errors.ts"
import { findProfile } from "../profile.ts"
import { flagWording, type QueryRequest, runQuery } from "../query.ts"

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
    {
      name: "summary",
      description:
        "Give the count of rows and the time on stderr even when stdout is not a terminal",
    },
  ],
  examples: [
    {
      command: 'postuisql query shop "SELECT id, status, total FROM orders ORDER BY id" --limit 3',
      stdout: `id  status     total
--  -------  -------
 1  shipped  1324.94
 2  paid     1081.88
 3  pending   649.90`,
      stderr: "3 rows (stopped by --limit, there may be more) in 12 ms",
    },
    {
      command:
        'postuisql query shop "SELECT id, total, details, shipped_at FROM orders WHERE id = :id" --param id=42 --format json',
      stdout:
        '[{"id":42,"total":1081.88,"details":{"gift": false, "coupon": null, "channel": "web"},"shipped_at":null}]',
      stderr: "1 row in 12 ms",
    },
    {
      command:
        "postuisql query shop --file .postuisql/queries/sales/revenue.sql --param since=2026-12-01 --format csv",
      stdout: `month,orders,revenue
2026-12,938,681264.80`,
      stderr: "1 row in 12 ms",
    },
    {
      command:
        'echo "SELECT count(*) AS customers FROM customers" | postuisql query shop - --format json',
      stdout: '[{"customers":2000}]',
      stderr: "1 row in 12 ms",
    },
    {
      command:
        'postuisql query shop "UPDATE products SET stock = :stock WHERE id = :id RETURNING id, stock" --param id=7 --param stock=370 --write --summary --format json',
      stdout: '[{"id":7,"stock":370}]',
      stderr: "UPDATE: 1 row in 12 ms",
    },
  ],
  run: async (context) => {
    const { input } = context
    const profile = await findProfile(context, input.required("profile"))
    const request: QueryRequest = {
      sql: await readSql(context),
      params: input.list("param"),
      limit: input.integer("limit"),
      write: input.has("write"),
      wording: flagWording("queries can only read by default. Add --write to run it."),
    }
    await runQuery(context, profile, request, input.has("summary") ? context.note : context.summary)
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
