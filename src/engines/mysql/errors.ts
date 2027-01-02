// The errors of a MySQL or MariaDB server, whose numbers are the same but for a few.
import { ServerError, type ServerProblem } from "../../core/index.ts"

/** What a number means. Only the numbers that the SQLSTATE does not explain are here. */
const problems: ReadonlyMap<number, ServerProblem> = new Map<number, ServerProblem>([
  // A transaction that only reads, and a server started with --read-only.
  [1792, "read-only"],
  [1290, "read-only"],
  [1836, "read-only"],
  // The server says the same for an unknown user, so that nobody can guess which names exist.
  [1045, "wrong-password"],
  // The host is blocked or has no right to connect, and the accounts that do not log in this way.
  [1129, "login"],
  [1130, "login"],
  [1251, "login"],
  [1698, "login"],
  // The password has expired, and the account is locked: MySQL, then MariaDB.
  [1820, "login"],
  [1862, "login"],
  [3118, "login"],
  [4151, "login"],
  // Stopped by KILL QUERY, then by the limit of time of MySQL and of MariaDB.
  [1317, "cancelled"],
  [3024, "cancelled"],
  [1969, "cancelled"],
  // Another session held a table or a row for longer than the limit.
  [1205, "locked"],
  // To stop the session of another account, and its statement by its number on MariaDB.
  [1095, "permission"],
  [1979, "permission"],
  [1044, "permission"],
  [1142, "permission"],
  [1143, "permission"],
  [1227, "permission"],
  [1370, "permission"],
  // A column without a default value, then a CHECK of MySQL and of MariaDB.
  [1364, "constraint"],
  [3819, "constraint"],
  [4025, "constraint"],
  [1265, "value"],
  [1366, "value"],
  [1411, "value"],
  // A text with characters that the character set of its column does not have.
  [3988, "value"],
])

/** An error reported by MySQL or MariaDB. Neither says where it is in the statement. */
export class MysqlError extends ServerError {
  /** The number of the error, such as 1064. `code` has the same as text. */
  readonly number: number
  /** The five characters of the SQLSTATE, or nothing before the login. Many errors share `HY000`. */
  readonly sqlState: string

  constructor(number: number, sqlState: string, message: string) {
    super({
      code: String(number),
      message,
      detail: null,
      hint: null,
      position: null,
      where: null,
      schema: null,
      table: null,
      column: null,
      constraint: null,
    })
    this.name = "MysqlError"
    this.number = number
    this.sqlState = sqlState
  }

  override get problem(): ServerProblem {
    const problem = problems.get(this.number)
    if (problem !== undefined) {
      return problem
    }
    if (this.sqlState === "25006") {
      return "read-only"
    }
    switch (this.sqlState.slice(0, 2)) {
      case "22":
        return "value"
      case "23":
        return "constraint"
      case "28":
        return "login"
      default:
        return "other"
    }
  }
}
