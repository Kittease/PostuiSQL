import type { CopyOut, RequestOptions } from "../core/connection.ts"
import { cancelledError } from "../core/errors.ts"
import type { Requests } from "../core/requests.ts"
import type { Field, Notice } from "../core/result.ts"
import type { Channel } from "./channel.ts"
import { binaryError, encodeCopy } from "./copy.ts"
import { encodeDescribe, encodeParse, encodeSync } from "./protocol/encode.ts"
import type { BackendMessage } from "./protocol/messages.ts"
import { countOf, toNotice, toPgError } from "./results.ts"

/** How many bytes wait for the caller before the server has to wait too. */
const mostHeld = 256 * 1024

/**
 * A running `COPY ... TO STDOUT`.
 *
 * The whole copy is one request, so that a cancellation or a time limit stops it at any moment. A
 * server that waits for us to read does not see a cancellation: whatever stops the copy first
 * reads, and drops, all that it sends.
 */
export class ServerCopyOut implements CopyOut {
  /**
   * Settles when the connection is free for another request. It never does if `open` was not
   * called.
   */
  readonly released: Promise<void>
  readonly #channel: Channel
  readonly #requests: Requests
  readonly #request: Buffer
  readonly #onNotice: ((notice: Notice) => void) | undefined
  #release = () => {}
  #fields: readonly Field[] = []
  #rowCount: number | null = null
  /** The data that the caller did not take yet. */
  #pieces: Buffer[] = []
  #held = 0
  #started = false
  #dropping = false
  #over = false
  /** What the server or we refused. */
  #refusal: Error | null = null
  /** Why the copy ended too early, for the caller. */
  #failure: Error | null = null
  #wake = () => {}

  /**
   * Sends nothing yet. Throws a `RefusedError` for a text that cannot be sent.
   *
   * @param query is described first. With one Sync for both, the tables that it locks stay locked
   * until the end of the copy.
   */
  constructor(
    channel: Channel,
    requests: Requests,
    sql: string,
    query: string | undefined,
    onNotice: ((notice: Notice) => void) | undefined,
  ) {
    this.#channel = channel
    this.#requests = requests
    this.#onNotice = onNotice
    const described =
      query === undefined ? [] : [encodeParse("", query), encodeDescribe("statement", "")]
    this.#request = Buffer.concat([...described, encodeCopy(sql), encodeSync()])
    this.released = new Promise<void>((resolve) => {
      this.#release = resolve
    })
  }

  get fields(): readonly Field[] {
    return this.#fields
  }

  get rowCount(): number | null {
    return this.#rowCount
  }

  /**
   * Sends the statement, and waits until the server starts to copy. It must be the turn of the copy
   * on the connection, until `released`.
   */
  async open(options: RequestOptions): Promise<void> {
    const { outcome, settled } = this.#requests.start(
      options,
      () => this.#run(),
      () => {
        this.#drop()
        return false
      },
    )
    void settled.then(this.#release)
    outcome.then(
      () => this.#finish(null),
      (error: unknown) => this.#finish(error instanceof Error ? error : new Error(String(error))),
    )
    while (!this.#started && !this.#over) {
      await this.#change()
    }
    if (this.#failure !== null) {
      throw this.#failure
    }
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<Buffer, void, undefined> {
    try {
      for (let piece = await this.#next(); piece !== null; piece = await this.#next()) {
        yield piece
      }
    } finally {
      // After a cancellation that the server never got, the caller does not wait for the end.
      if (!this.#over) {
        await this.close()
      }
    }
  }

  async close(): Promise<void> {
    if (!this.#over) {
      this.#drop()
      await this.#stop()
    }
    this.#pieces = []
    await this.released
  }

  /** Has the server stop. When it cannot be asked, it goes on to the end of the data. */
  async #stop(): Promise<void> {
    try {
      await this.#requests.cancel()
    } catch {
      // What it sends is dropped.
    }
  }

  async #run(): Promise<void> {
    try {
      await this.#channel.exchange(this.#request, (message) => this.#handle(message))
    } finally {
      this.#channel.resume()
    }
    if (this.#refusal !== null) {
      throw this.#refusal
    }
    if (this.#dropping) {
      // The server was done before it could stop, but a part of the data is gone.
      throw cancelledError()
    }
  }

  /** Takes the next message of the server. Returns true for the last one. */
  #handle(message: BackendMessage): boolean {
    switch (message.type) {
      case "rowDescription":
        this.#fields = message.fields
        break
      case "copyOutResponse":
        if (message.formats.format === "binary") {
          this.#refusal = binaryError()
          this.#drop()
          void this.#stop()
          break
        }
        this.#started = true
        this.#wake()
        break
      case "copyData":
        this.#add(message.data)
        break
      case "commandComplete":
        this.#rowCount = countOf(message.command)
        break
      case "errorResponse":
        this.#refusal ??= toPgError(message.fields)
        break
      case "noticeResponse":
        this.#onNotice?.(toNotice(message.fields))
        break
      case "readyForQuery":
        return true
      default:
        break
    }
    return false
  }

  #add(data: Buffer): void {
    if (this.#dropping) {
      return
    }
    this.#pieces.push(data)
    this.#held += data.length
    if (this.#held >= mostHeld) {
      this.#channel.pause()
    }
    this.#wake()
  }

  /** Lets go of the data, now and until the end. */
  #drop(): void {
    this.#dropping = true
    this.#pieces = []
    this.#held = 0
    this.#channel.resume()
  }

  #finish(failure: Error | null): void {
    this.#over = true
    this.#failure = failure
    this.#wake()
  }

  /** All that came since the last call, or null at the end of the data. */
  async #next(): Promise<Buffer | null> {
    while (this.#pieces.length === 0 && !this.#over) {
      await this.#change()
    }
    if (this.#failure !== null) {
      throw this.#failure
    }
    if (this.#pieces.length === 0) {
      return null
    }
    const piece = Buffer.concat(this.#pieces)
    this.#pieces = []
    this.#held = 0
    if (!this.#over) {
      this.#channel.resume()
    }
    return piece
  }

  /** Waits for the server to send something, or for the end. */
  #change(): Promise<void> {
    return new Promise((resolve) => {
      this.#wake = resolve
    })
  }
}
