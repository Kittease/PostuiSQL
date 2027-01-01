import type { Socket } from "node:net"
import type { TransactionState } from "../core/connection.ts"
import { ConnectionError, type ConnectionProblem } from "../core/errors.ts"
import { encodeTerminate } from "./protocol/encode.ts"
import type { BackendMessage } from "./protocol/messages.ts"
import { BackendParser } from "./protocol/parser.ts"

/** How long the server has to close its side after we said goodbye. */
const closingMs = 1000

/** What a second connection needs to cancel a statement of this one. */
export interface BackendKey {
  readonly processId: number
  readonly secretKey: Buffer
}

/** A request waiting for its answer. */
interface Exchange {
  readonly handle: (message: BackendMessage) => boolean
  readonly resolve: () => void
  readonly reject: (error: unknown) => void
}

/**
 * The messages going both ways on one socket. It keeps what the server says about the session at
 * any time, gives the other messages to the request in progress, and notices when the connection
 * is gone.
 */
export class Channel {
  /** The settings the server reports, such as `server_version`, at their last value. */
  readonly parameters = new Map<string, string>()
  /** True while the open transaction is one we added, which the user is not told about. */
  implicit = false
  /** Settles when the connection is gone, for any reason. */
  readonly gone: Promise<void>
  readonly #socket: Socket
  readonly #parser = new BackendParser()
  #transactionState: TransactionState = "idle"
  #backendKey: BackendKey | null = null
  #exchange: Exchange | null = null
  #problem: ConnectionProblem | null = null
  #reason = ""
  /** The error after which the server closes the connection. */
  #lastWords = ""
  #droppedIdle = false
  #tellGone = () => {}
  /** Wakes those who wait for what they sent to leave the memory. */
  #waiting: (() => void)[] = []

  constructor(socket: Socket) {
    this.#socket = socket
    this.gone = new Promise<void>((resolve) => {
      this.#tellGone = resolve
    })
    socket.on("data", (chunk: Buffer) => this.#receive(chunk))
    socket.on("drain", () => this.#wakeSenders())
    socket.on("error", (error: Error) => this.#drop(error.message))
    socket.on("end", () => this.#drop(""))
    socket.on("close", () => this.#drop(""))
  }

  get transactionState(): TransactionState {
    return this.#transactionState
  }

  /** Null until the end of the login, and when the server does not support cancelling. */
  get backendKey(): BackendKey | null {
    return this.#backendKey
  }

  /** Whether the connection is gone, for any reason. */
  get ended(): boolean {
    return this.#problem !== null
  }

  /**
   * Whether the connection dropped inside a transaction and between two requests, so that no
   * request could tell.
   */
  get droppedInTransaction(): boolean {
    return this.#droppedIdle
  }

  /** Throws the `ConnectionError` that says why the connection is gone, if it is. */
  checkOpen(): void {
    if (this.#problem !== null) {
      throw new ConnectionError(this.#problem, this.#reason)
    }
  }

  /**
   * Sends a request, then gives each message of the server to `handle` until it returns true. If
   * `handle` throws, the exchange stops with that error, and the channel must be closed.
   *
   * One exchange runs at a time. Rejects with a `ConnectionError` when the connection goes away.
   */
  async exchange(request: Buffer, handle: (message: BackendMessage) => boolean): Promise<void> {
    this.checkOpen()
    if (this.#exchange !== null) {
      throw new Error("Another request is still waiting for its answer.")
    }
    await new Promise<void>((resolve, reject) => {
      this.#exchange = { handle, resolve, reject }
      this.#socket.write(request)
    })
  }

  /** Sends bytes inside of an exchange. */
  write(bytes: Buffer): void {
    if (this.#problem === null) {
      this.#socket.write(bytes)
    }
  }

  /**
   * Sends bytes inside of an exchange, and resolves when more can be sent without piling up in
   * memory. It also does when the connection is gone, which the exchange tells.
   */
  async send(bytes: Buffer): Promise<void> {
    if (this.#problem !== null || this.#socket.write(bytes)) {
      return
    }
    await new Promise<void>((resolve) => {
      this.#waiting.push(resolve)
    })
  }

  /**
   * Stops reading, so that the server has to wait too. Messages already received still come. Call
   * `resume` before the end of the exchange: nothing else tells that the connection is gone.
   */
  pause(): void {
    if (this.#problem === null) {
      this.#socket.pause()
    }
  }

  /** Reads again after `pause`. */
  resume(): void {
    if (this.#problem === null) {
      this.#socket.resume()
    }
  }

  /** Says goodbye and closes the connection. The request in progress rejects. Safe to repeat. */
  async close(): Promise<void> {
    if (this.#problem !== null) {
      return
    }
    this.#socket.resume()
    this.#end("closed", "The connection is closed. Connect again.")
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.#socket.destroy()
        resolve()
      }, closingMs)
      this.#socket.once("close", () => {
        clearTimeout(timer)
        resolve()
      })
      this.#socket.end(encodeTerminate())
    })
  }

  #receive(chunk: Buffer): void {
    for (const message of this.#parser.push(chunk)) {
      if (this.#problem !== null) {
        return
      }
      this.#dispatch(message)
    }
  }

  #dispatch(message: BackendMessage): void {
    switch (message.type) {
      case "parameterStatus":
        this.parameters.set(message.name, message.value)
        return
      case "backendKeyData":
        this.#backendKey = { processId: message.processId, secretKey: message.secretKey }
        return
      case "protocolError":
        // What was lost may be a row or the end of a statement: no later answer can be trusted.
        this.#end("protocol", message.error.message)
        this.#socket.destroy()
        return
      case "readyForQuery":
        this.#transactionState = message.transactionState
        break
      case "errorResponse":
        if (message.fields.severity !== "ERROR") {
          this.#lastWords = message.fields.message
        }
        break
      default:
        break
    }
    const exchange = this.#exchange
    if (exchange === null) {
      if (this.#lastWords !== "") {
        // The server leaves. Waiting for the socket to close would let a statement be sent.
        this.#drop("")
      }
      return
    }
    try {
      if (exchange.handle(message)) {
        this.#exchange = null
        exchange.resolve()
      }
    } catch (error) {
      this.#exchange = null
      exchange.reject(error)
    }
  }

  /** The socket is gone, and we did not close it. */
  #drop(cause: string): void {
    if (this.#problem !== null) {
      this.#socket.destroy()
      return
    }
    const words = this.#lastWords || cause
    const reason = words === "" ? "" : `: ${words}`
    const isOpen = this.#transactionState !== "idle" && !this.implicit
    this.#droppedIdle = isOpen && this.#exchange === null
    // Nobody knows whether a COMMIT that was sent went through.
    const doubt = this.#droppedIdle ? "" : ", unless it was being committed"
    const undone = isOpen ? ` The transaction that was open is rolled back${doubt}.` : ""
    this.#end("lost", `The connection to the server was lost${reason}.${undone} Try again.`)
    this.#socket.destroy()
  }

  #end(problem: ConnectionProblem, reason: string): void {
    if (this.#problem !== null) {
      return
    }
    this.#problem = problem
    this.#reason = reason
    this.#transactionState = "idle"
    const exchange = this.#exchange
    this.#exchange = null
    exchange?.reject(new ConnectionError(problem, reason))
    this.#wakeSenders()
    this.#tellGone()
  }

  #wakeSenders(): void {
    const waiting = this.#waiting
    this.#waiting = []
    for (const wake of waiting) {
      wake()
    }
  }
}
