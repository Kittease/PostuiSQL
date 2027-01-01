// The check of a piece of SQL typed in a form, with the rules of each engine.
import type { Dialect } from "../../../src/core/index.ts"
import { mariadbDialect } from "../../../src/engines/mariadb/dialect.ts"
import { mysqlDialect } from "../../../src/engines/mysql/dialect.ts"
import { postgresqlDialect } from "../../../src/engines/postgresql/dialect.ts"
import { sqliteDialect } from "../../../src/engines/sqlite/dialect.ts"
import { fragmentProblem } from "../../../src/sql/fragment.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "$$a;b$$ accepted",
  "$t$é;b A string is not closed. Write $t$ where it ends.",
  "[a A quoted name is not closed. Write ] where it ends.",
  "f(a[1)] A ) is where a ] was expected. Correct it.",
  "0) A ) closes nothing. Remove it, or open it before.",
  "/*!50001 0 */ The server runs what is in a comment that starts with /*!50001. Write it without the comment.",
  "delimiter = ',' accepted",
  "0, drop column b A comma adds another part to the statement, and this field is only one. Remove it, or write it in parentheses.",
  "list: a, lower(b) desc accepted",
  "list: a, b; c A semicolon ends the statement, and this is only a part of it. Remove it.",
]

const lists: readonly string[] = ["", "a", "a, lower(b) desc", "a, b; c", "a, (b"]

const pieces: readonly string[] = [
  "0, drop column b",
  "",
  "'a;b'",
  "now()",
  "numeric(10,2)",
  '"a--b"',
  "$$a;b$$",
  "$t$é;b",
  "'é漢🐘",
  "'a\\'",
  "[a",
  "text[]",
  "f(a[1)]",
  "((1)",
  "0)",
  "0; drop table a",
  "5--1",
  "0 /* a",
  "/*!50001 0 */",
  "/*M! 0 */",
  "delimiter = ','",
]

function show(name: string, dialect: Dialect): void {
  console.log(`== ${name}`)
  for (const sql of pieces) console.log(sql, fragmentProblem(sql, dialect) ?? "accepted")
  for (const sql of lists) {
    console.log("list:", sql, fragmentProblem(sql, dialect, { isList: true }) ?? "accepted")
  }
}

export async function run(): Promise<void> {
  show("PostgreSQL", postgresqlDialect)
  show("SQLite", sqliteDialect)
  show("MySQL", mysqlDialect)
  show("MariaDB", mariadbDialect)
}
