// Keeps a session from writing. On these servers a `SET` or a procedure lifts every other way: a
// transaction that only reads can be committed, and the next one writes. An XA transaction can only be
// left with its id, which we draw each time and tell nobody.
import { randomBytes } from "node:crypto"
import {
  type Dialect,
  isCancelled,
  type Notice,
  RefusedError,
  ServerError,
} from "../../../core/index.ts"
import type { Statement } from "../../../sql/statements.ts"
import { MysqlError } from "../errors.ts"
import { transactionCommandOf } from "./read-only.ts"
import { verbOf } from "./rules.ts"
import type { Session } from "./session.ts"

/** What the server says of a command that would leave an XA transaction. */
const refusedInside = 1399

/** The server knows no XA transaction with this id. */
const unknownId = 1397

/** How many times a command is sent again when a request to stop the one before stops it instead. */
const maxTries = 20

/**
 * The modes that change where a string or a name ends: see `otherSyntax` of `connection.ts`. In this
 * order, since `ANSI` is a part of the first one.
 */
const syntaxModes: readonly string[] = [
  ...["ANSI_QUOTES", "NO_BACKSLASH_ESCAPES", "ANSI"],
  ...["DB2", "MAXDB", "MSSQL", "ORACLE", "POSTGRESQL"],
]

const snapshotNotice: Notice = {
  severity: "NOTICE",
  code: "",
  message: "On a read-only profile, the transaction sees the rows as they are at its first query.",
  detail: null,
  hint: null,
}

/**
 * Runs each statement of a read-only session in an XA transaction that only reads, and does the
 * `BEGIN` and the `COMMIT` of the user, which the server refuses there.
 *
 * None of its errors holds an id, nor the text of the server, which could quote it.
 */
export class ReadOnlyGuard {
  readonly #session: Session
  readonly #dialect: Dialect
  readonly #settings: string
  #id: string | null = null
  /** Whether the server said that it opened the transaction. */
  #isStarted = false

  constructor(session: Session, dialect: Dialect) {
    this.#session = session
    this.#dialect = dialect
    this.#settings = settingsFor(session)
  }

  /**
   * Prepares the session for a statement of the user, in the transaction that is open or in one of
   * its own, which lasts until `settle`.
   *
   * @returns null when the statement has to be sent, or what to tell of one that is done.
   */
  async admit(statement: Statement): Promise<readonly Notice[] | null> {
    const command = transactionCommandOf(statement, this.#dialect)
    if (command !== null) {
      await this.close()
      if (command.begins) {
        await this.open()
      }
      return command.wantsSnapshot ? [snapshotNotice] : []
    }
    if (this.#id === null) {
      await this.#start(true)
      return null
    }
    await this.checkHeld()
    // The statement before may have changed them.
    await this.#session.query(this.#settings)
    return null
  }

  /** Opens a transaction that lasts until `close`. */
  async open(): Promise<void> {
    await this.#start(false)
  }

  /** Ends the transaction that `admit` opened for one statement, if it did. */
  async settle(): Promise<void> {
    if (this.#session.channel.implicit) {
      await this.close()
    }
  }

  /**
   * Ends the transaction that is open, if any. When the server does not end it as it should, the
   * session is closed, and the error says so.
   */
  async close(): Promise<void> {
    const id = this.#id
    if (id === null) {
      return
    }
    const wasStarted = this.#isStarted
    try {
      try {
        await this.#insist(`XA END '${id}'`)
      } catch (error) {
        // After a deadlock, it ends with an error. The next answer is the one that counts.
        if (!(error instanceof MysqlError)) {
          throw error
        }
      }
      await this.#insist(`XA ROLLBACK '${id}'`)
    } catch (error) {
      if (!(error instanceof MysqlError)) {
        throw error
      }
      if (error.number === unknownId && !wasStarted) {
        return
      }
      await this.#session.close()
      throw new RefusedError(
        error.number === unknownId
          ? "The statement ended the transaction that keeps this session from writing, so it may have changed data. Check what it did. The session is closed, and the next statement opens another."
          : "The server did not end the transaction that keeps this session from writing. The session is closed, and the next statement opens another.",
      )
    } finally {
      this.#id = null
      this.#isStarted = false
      this.#session.channel.implicit = false
    }
  }

  /** Throws when the transaction that is open ended without us. Nothing may run after it. */
  async checkHeld(): Promise<void> {
    const { channel } = this.#session
    if (this.#id === null || channel.ended || channel.inTransaction) {
      return
    }
    await this.close()
    throw new RefusedError("The server rolled back the transaction. Start another one.")
  }

  /** Says why the server refused a statement that would have left the transaction. */
  explain(error: unknown, statement: Statement): unknown {
    return error instanceof MysqlError && error.number === refusedInside
      ? new MysqlError(
          refusedInside,
          "25006",
          `${verbOf(statement)} cannot run here, where statements can only read: it would end the transaction that prevents writing.`,
        )
      : error
  }

  async #start(implicit: boolean): Promise<void> {
    await this.#session.query(this.#settings)
    const id = randomBytes(16).toString("hex")
    // Before the answer: when the command is stopped, nobody knows whether the server took it.
    this.#id = id
    this.#isStarted = false
    this.#session.channel.implicit = implicit
    try {
      await this.#session.query(`XA START '${id}'`)
    } catch (error) {
      await this.close()
      throw error instanceof ServerError && !isCancelled(error)
        ? new RefusedError(
            `The server did not open the transaction that keeps this session from writing (error ${error.code}), so the statement did not run. Try again.`,
          )
        : error
    }
    this.#isStarted = true
  }

  /** Sends a command until it is not stopped in place of the statement before. */
  async #insist(sql: string): Promise<void> {
    for (let left = maxTries; ; left -= 1) {
      try {
        await this.#session.query(sql)
        return
      } catch (error) {
        if (!isCancelled(error) || left <= 1) {
          throw error
        }
      }
    }
  }
}

/**
 * Checks that the server keeps a session from writing, and throws a `RefusedError` when it does not:
 * some have no XA transactions, or a proxy in front of them that does not follow them.
 */
export async function proveReadOnly(session: Session, dialect: Dialect): Promise<void> {
  const guard = new ReadOnlyGuard(session, dialect)
  let holds = false
  try {
    await guard.open()
    try {
      await session.query("COMMIT")
    } catch (error) {
      holds = error instanceof MysqlError && error.number === refusedInside
    }
    await guard.close()
  } catch (error) {
    // Anything else, such as a lost connection, says nothing about the server.
    if (isCancelled(error) || !(error instanceof ServerError || error instanceof RefusedError)) {
      throw error
    }
    holds = false
  }
  if (!holds) {
    throw new RefusedError(
      "This server cannot promise that nothing is written: PostuiSQL needs its XA transactions for that, and they do not work here. So it does not open a read-only profile. Set read_only = false, and use an account that can only read.",
    )
  }
}

/**
 * What a statement may have changed and that the next one relies on: transactions only read, and the
 * server cuts a text into strings and names as we do. Otherwise, one could hide `INTO OUTFILE`.
 */
function settingsFor({ isMariaDb, server }: Session): string {
  // The old name is the only one of MySQL 5.7.19 and MariaDB 11.0, and the next versions drop it.
  const hasNewName = server.versionNumber >= (isMariaDb ? 110_101 : 80_000)
  const modes = syntaxModes.reduce((kept, name) => `REPLACE(${kept}, '${name}', '')`, "@@sql_mode")
  return [
    `SET @@session.${hasNewName ? "transaction_read_only" : "tx_read_only"} = 1`,
    "@@session.character_set_client = utf8mb4",
    `@@session.sql_mode = ${modes}`,
  ].join(", ")
}
