// The tunnels of the program. Connections to the same database through the same SSH server share one,
// which ends with the last of them.
import { ConnectionError, cancelledError } from "../core/errors.ts"
import { orAborted } from "../core/turns.ts"
import {
  openTunnel,
  systemSsh,
  type Tunnel,
  type TunnelSettings,
  type TunnelTarget,
} from "./tunnel.ts"

/** A tunnel that someone uses. It stays until `close`, or until `ssh` ends by itself. */
export interface HeldTunnel {
  /**
   * The port of 127.0.0.1 that leads to the database now. Ask it before each connection: when the
   * tunnel has ended, it is opened again, on another port and without a question. Rejects with the
   * reason of `ssh`, or as cancelled when `signal` aborts first.
   */
  port(signal?: AbortSignal): Promise<number>
  /**
   * Why the SSH server refused the last connection to the database, or null when `ssh` says nothing of
   * it in half a second.
   */
  refusal(): Promise<ConnectionError | null>
  /** Gives the tunnel back. Resolves when `ssh` is gone, or at once when another one uses it. */
  close(): Promise<void>
}

/** How to open a tunnel. */
export interface TunnelOptions {
  /** Whether `ssh` can ask its questions in the terminal, which must be lent to it. No by default. */
  readonly asks?: boolean
  readonly signal?: AbortSignal | undefined
}

/** A tunnel that opens. A class, as scriptc can copy the objects of an interface, and one is compared. */
class Opening {
  readonly asks: boolean
  readonly abort = new AbortController()
  readonly tunnel: Promise<Tunnel>
  /** How many wait for it. */
  waiting = 0

  constructor(target: TunnelTarget, asks: boolean, settings: TunnelSettings) {
    this.asks = asks
    this.tunnel = openTunnel(target, asks, this.abort.signal, settings)
  }
}

/** Opens the tunnels, and shares them. */
export class Tunnels {
  readonly #settings: TunnelSettings
  readonly #shared = new Map<string, SharedTunnel>()

  constructor(settings: TunnelSettings = systemSsh) {
    this.#settings = settings
  }

  /**
   * Opens a tunnel, or joins the one that leads to the same place. Rejects with the reason of `ssh`, or
   * as cancelled when `signal` aborts first: `ssh` then ends, unless someone else uses it.
   */
  async open(target: TunnelTarget, options: TunnelOptions = {}): Promise<HeldTunnel> {
    const { asks = false, signal } = options
    const { server, host, port } = target
    // None of them has a space.
    const key = `${server.user ?? ""} ${server.host} ${server.port ?? ""} ${host} ${port}`
    const shared = this.#shared.get(key) ?? new SharedTunnel(target, this.#settings)
    this.#shared.set(key, shared)
    shared.users++
    let isHeld = true
    const close = async (): Promise<void> => {
      if (!isHeld) {
        return
      }
      isHeld = false
      shared.users--
      if (shared.users === 0) {
        this.#shared.delete(key)
        await shared.end()
      }
    }
    try {
      await shared.port(asks, signal)
    } catch (error) {
      await close()
      throw error
    }
    return {
      port: async (signal) => {
        if (!isHeld) {
          throw new ConnectionError("closed", "The connection is closed. Connect again.")
        }
        return shared.port(false, signal)
      },
      refusal: () => shared.refusal(),
      close,
    }
  }
}

/** A tunnel and those who use it. It can end and open again while they do. */
class SharedTunnel {
  /** How many use it. */
  users = 0
  readonly #target: TunnelTarget
  readonly #settings: TunnelSettings
  #tunnel: Tunnel | null = null
  #opening: Opening | null = null

  constructor(target: TunnelTarget, settings: TunnelSettings) {
    this.#target = target
    this.#settings = settings
  }

  /** The port of the tunnel, which opens first when there is none. */
  async port(asks: boolean, signal: AbortSignal | undefined): Promise<number> {
    while (this.#tunnel === null || this.#tunnel.ended) {
      if (signal?.aborted) {
        throw cancelledError()
      }
      const opening = this.#opening ?? this.#open(asks)
      try {
        const { port } = await this.#wait(opening, signal)
        return port
      } catch (error) {
        // Someone else opened it without letting `ssh` ask. This one does.
        if (!asks || opening.asks || signal?.aborted) {
          throw error
        }
      }
    }
    return this.#tunnel.port
  }

  async refusal(): Promise<ConnectionError | null> {
    return this.#tunnel === null ? null : this.#tunnel.refusal()
  }

  /** Ends the tunnel, and what opens it. */
  async end(): Promise<void> {
    this.#opening?.abort.abort()
    this.#opening = null
    await this.#tunnel?.end()
  }

  #open(asks: boolean): Opening {
    const opening = new Opening(this.#target, asks, this.#settings)
    this.#opening = opening
    const done = () => {
      // Another one can have started, when this one was given up.
      if (this.#opening === opening) {
        this.#opening = null
      }
    }
    // Before those who wait for it are told.
    opening.tunnel.then((tunnel) => {
      if (opening.abort.signal.aborted) {
        void tunnel.end()
      } else {
        this.#tunnel = tunnel
      }
      done()
    }, done)
    return opening
  }

  /** Waits for a tunnel that opens. The last one who gives up ends it. */
  async #wait(opening: Opening, signal: AbortSignal | undefined): Promise<Tunnel> {
    opening.waiting++
    try {
      return await orAborted(opening.tunnel, signal)
    } finally {
      opening.waiting--
      if (opening.waiting === 0 && signal?.aborted && this.#opening === opening) {
        this.#opening = null
        opening.abort.abort()
      }
    }
  }
}
