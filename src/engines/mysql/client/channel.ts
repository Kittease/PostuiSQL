// The packets going both ways on one socket.
import type { Socket } from "node:net"
import { ConnectionError, type ConnectionProblem } from "../../../core/index.ts"
import { int4, ProtocolViolation } from "./bytes.ts"
import { answerKind, command, largestPacket, readError } from "./packets.ts"

/** How long the server has to close its side after we said goodbye. */
const closingMs = 1000

/** A request that waits for its answer. */
interface Exchange {
  readonly handle: (packet: Buffer) => boolean
  readonly resolve: () => void
  readonly reject: (error: unknown) => void
}

/**
 * Cuts what the socket receives into packets, gives them to the request in progress, and notices
 * when the connection is gone.
 */
export class Channel {
  /** Whether a transaction is open, as the last answer told. False once the connection is gone. */
  inTransaction = false
  /** Whether that transaction is ours and for one statement: the user has none open. */
  implicit = false
  /** Settles when the connection is gone, for any reason. */
  readonly gone: Promise<void>
  readonly #socket: Socket
  /** The number that the next packet must have, in either way. */
  #sequence: number
  #received: Buffer[] = []
  #size = 0
  /** The parts of a message that is longer than a packet. */
  #parts: Buffer[] = []
  #exchange: Exchange | null = null
  #problem: ConnectionProblem | null = null
  #reason = ""
  #droppedInTransaction = false
  #tellGone = () => {}

  /** @param sequence the number of the next packet: the greeting was read before. */
  constructor(socket: Socket, sequence: number) {
    this.#socket = socket
    this.#sequence = sequence
    this.gone = new Promise<void>((resolve) => {
      this.#tellGone = resolve
    })
    socket.on("data", (chunk: Buffer) => this.#receive(chunk))
    socket.on("error", (error: Error) => this.#drop(error.message))
    socket.on("end", () => this.#drop(""))
    socket.on("close", () => this.#drop(""))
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
    return this.#droppedInTransaction
  }

  /** Throws the `ConnectionError` that says why the connection is gone, if it is. */
  checkOpen(): void {
    if (this.#problem !== null) {
      throw new ConnectionError(this.#problem, this.#reason)
    }
  }

  /** Sends a command, as `exchange` does. */
  async run(code: number, body: Buffer, handle: (packet: Buffer) => boolean): Promise<void> {
    if (this.#exchange === null) {
      this.#sequence = 0
    }
    await this.exchange(Buffer.concat([Buffer.from([code]), body]), handle)
  }

  /**
   * Sends a message, then gives each one of the server to `handle` until it returns true. If
   * `handle` throws, the exchange stops with that error. A `ProtocolViolation` closes the connection,
   * and rejects with a `ConnectionError`. After any other error, `handle` must have read the whole
   * answer.
   *
   * One exchange runs at a time. Rejects with a `ConnectionError` when the connection goes away.
   */
  async exchange(message: Buffer, handle: (packet: Buffer) => boolean): Promise<void> {
    this.checkOpen()
    if (this.#exchange !== null) {
      throw new Error("Another request is still waiting for its answer.")
    }
    await new Promise<void>((resolve, reject) => {
      this.#exchange = { handle, resolve, reject }
      this.#send(message)
    })
  }

  /** Sends a command that the server never answers, between two exchanges. */
  tell(code: number, body: Buffer): void {
    if (this.#problem === null && this.#exchange === null) {
      this.#sequence = 0
      this.#send(Buffer.concat([Buffer.from([code]), body]))
    }
  }

  /** Sends a message inside of an exchange. */
  write(message: Buffer): void {
    if (this.#problem === null) {
      this.#send(message)
    }
  }

  /** Says goodbye and closes the connection. The request in progress rejects. Safe to repeat. */
  async close(): Promise<void> {
    if (this.#problem !== null) {
      return
    }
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
      this.#sequence = 0
      this.#send(Buffer.from([command.quit]))
      this.#socket.end()
    })
  }

  #send(message: Buffer): void {
    let at = 0
    // A message that ends with a full packet is followed by an empty one.
    for (let goesOn = true; goesOn; ) {
      const part = message.subarray(at, at + largestPacket)
      this.#socket.write(Buffer.concat([packetHeader(part.length, this.#sequence), part]))
      this.#sequence = (this.#sequence + 1) % 256
      at += part.length
      goesOn = part.length === largestPacket
    }
  }

  #receive(chunk: Buffer): void {
    this.#received.push(chunk)
    this.#size += chunk.length
    const first = this.#received[0] ?? chunk
    // Joining the chunks each time would copy a long value again and again.
    if (this.#size < 4 || (first.length >= 4 && this.#size < 4 + first.readUIntLE(0, 3))) {
      return
    }
    const all = this.#received.length === 1 ? chunk : Buffer.concat(this.#received)
    let at = 0
    while (all.length - at >= 4) {
      const length = all.readUIntLE(at, 3)
      const end = at + 4 + length
      if (end > all.length) {
        break
      }
      this.#sequence = (all.readUInt8(at + 3) + 1) % 256
      const part = all.subarray(at + 4, end)
      at = end
      if (length === largestPacket) {
        this.#parts.push(part)
        continue
      }
      const message = this.#parts.length === 0 ? part : Buffer.concat([...this.#parts, part])
      this.#parts = []
      this.#dispatch(message)
      if (this.#problem !== null) {
        return
      }
    }
    this.#received = at === all.length ? [] : [all.subarray(at)]
    this.#size = all.length - at
  }

  #dispatch(packet: Buffer): void {
    const exchange = this.#exchange
    if (exchange === null) {
      // The server only speaks first to say why it leaves, as after a long time without a request.
      const isError = packet.length > 2 && packet.readUInt8(0) === answerKind.error
      this.#drop(isError ? readError(packet).message : "")
      return
    }
    try {
      if (exchange.handle(packet)) {
        this.#exchange = null
        exchange.resolve()
      }
    } catch (error) {
      if (error instanceof ProtocolViolation) {
        // What was lost may be a row or the end of a statement: no later answer can be trusted.
        this.#end("protocol", `${error.message} The connection is closed. Connect again.`)
        this.#socket.destroy()
        return
      }
      this.#exchange = null
      exchange.reject(error)
    }
  }

  /** The socket is gone, and we did not close it. */
  #drop(cause: string): void {
    if (this.#problem === null) {
      // The server ends some of its sentences with a dot.
      const reason = cause === "" ? "" : `: ${cause.replace(/\.$/, "")}`
      const isOpen = this.inTransaction && !this.implicit
      this.#droppedInTransaction = isOpen && this.#exchange === null
      // Nobody knows whether a COMMIT that was sent went through.
      const doubt = this.#droppedInTransaction ? "" : ", unless it was being committed"
      const undone = isOpen ? ` The transaction that was open is rolled back${doubt}.` : ""
      this.#end("lost", `The connection to the server was lost${reason}.${undone} Try again.`)
    }
    this.#socket.destroy()
  }

  #end(problem: ConnectionProblem, reason: string): void {
    if (this.#problem !== null) {
      return
    }
    this.#problem = problem
    this.#reason = reason
    this.inTransaction = false
    const exchange = this.#exchange
    this.#exchange = null
    exchange?.reject(new ConnectionError(problem, reason))
    this.#tellGone()
  }
}

/** The four bytes before the content of a packet. */
export function packetHeader(length: number, sequence: number): Buffer {
  const header = int4(length)
  header.writeUInt8(sequence, 3)
  return header
}
