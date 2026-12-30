import type { Connection, ConnectionTarget, SessionOptions } from "../connection.ts"
import { ConnectionError, PgError } from "../errors.ts"
import type { ConnectionService } from "../services.ts"
import { FakeConnection } from "./connection.ts"
import { FakeDatabase } from "./database.ts"
import { Gate } from "./gate.ts"

/**
 * Opens connections to databases in memory. `failNext` makes the next attempt fail, and `pause`
 * keeps attempts waiting. `timeoutMs` is ignored.
 */
export class FakeConnections extends Gate implements ConnectionService {
  /** The databases of the server. Its host, port and user do not matter. */
  readonly databases: FakeDatabase[]
  /** The only password accepted, or null when the server asks for none. */
  password: string | null = null
  /** Every connection that was opened, in order. */
  readonly opened: FakeConnection[] = []

  constructor(shop: FakeDatabase) {
    super()
    const empty = { name: "postgres", tables: [], foreignKeys: [], enums: [] }
    this.databases = [new FakeDatabase(empty), shop]
  }

  /** The last connection opened, or null when it is closed or there is none. */
  get current(): FakeConnection | null {
    const last = this.opened[this.opened.length - 1]
    return last === undefined || last.closed ? null : last
  }

  async connect(
    target: ConnectionTarget,
    password: string | null,
    options: SessionOptions = {},
  ): Promise<Connection> {
    await this.pass(options.signal)
    if (this.password !== null && password === null) {
      throw new ConnectionError("password-missing", "The server asks for a password.")
    }
    if (this.password !== null && password !== this.password) {
      const message = `password authentication failed for user "${target.user}"`
      throw new PgError({ severity: "FATAL", code: "28P01", message })
    }
    const database = this.databases.find((one) => one.name === target.database)
    if (database === undefined) {
      const message = `database "${target.database}" does not exist`
      throw new PgError({ severity: "FATAL", code: "3D000", message })
    }
    const connection = new FakeConnection(database, target)
    this.opened.push(connection)
    return connection
  }
}
