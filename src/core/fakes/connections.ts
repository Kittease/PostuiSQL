import type { Connection, ConnectionTarget, SessionOptions } from "../connection.ts"
import { ConnectionError, cancelledError, PgError } from "../errors.ts"
import type { ConnectionService, HeldTunnel, TunnelOptions } from "../services.ts"
import { FakeConnection } from "./connection.ts"
import { FakeDatabase } from "./database.ts"
import { Gate } from "./gate.ts"

/** A tunnel to nowhere, which a test can look at. */
export class FakeTunnel implements HeldTunnel {
  readonly target: ConnectionTarget
  /** Whether `ssh` could ask its questions. */
  readonly asks: boolean
  closed = false

  constructor(target: ConnectionTarget, asks: boolean) {
    this.target = target
    this.asks = asks
  }

  async port(): Promise<number> {
    return 1
  }

  async refusal(): Promise<ConnectionError | null> {
    return null
  }

  async close(): Promise<void> {
    this.closed = true
  }
}

/**
 * Opens connections to databases in memory. `failNext` makes the next attempt fail, and `pause`
 * keeps attempts waiting. `timeoutMs` is ignored. Neither changes what `openTunnel` does.
 */
export class FakeConnections extends Gate implements ConnectionService {
  /** The databases of the server. Its host, port and user do not matter. */
  readonly databases: FakeDatabase[]
  /** The only password accepted, or null when the server asks for none. */
  password: string | null = null
  /** Every connection that was opened, in order. */
  readonly opened: FakeConnection[] = []
  /**
   * Why `ssh` opens no tunnel when it cannot ask, or null when it opens one. A target that has an SSH
   * server then only connects while someone holds a tunnel to it.
   */
  tunnelProblem: ConnectionError | null = null
  /** Every tunnel that `openTunnel` gave, in order. Those that `connect` opens by itself are not there. */
  readonly tunnels: FakeTunnel[] = []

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
    if (target.ssh !== undefined && this.tunnelProblem !== null && !this.holdsTunnelTo(target)) {
      throw this.tunnelProblem
    }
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

  async openTunnel(
    target: ConnectionTarget,
    { asks = false, signal }: TunnelOptions = {},
  ): Promise<HeldTunnel | null> {
    if (target.ssh === undefined) {
      return null
    }
    if (signal?.aborted) {
      throw cancelledError()
    }
    if (this.tunnelProblem !== null && !asks && !this.holdsTunnelTo(target)) {
      throw this.tunnelProblem
    }
    const tunnel = new FakeTunnel(target, asks)
    this.tunnels.push(tunnel)
    return tunnel
  }

  private holdsTunnelTo({ ssh, host, port }: ConnectionTarget): boolean {
    return this.tunnels.some(
      ({ closed, target }) =>
        !closed && target.ssh === ssh && target.host === host && target.port === port,
    )
  }
}
