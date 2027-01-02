import { cancelledError } from "../core/errors.ts"
import { nextTurn } from "../core/import.ts"
import type { Notice, ResultSet } from "../core/result.ts"
import type { Channel } from "./channel.ts"
import { binaryError, encodeCopy } from "./copy.ts"
import {
  encodeCopyData,
  encodeCopyDone,
  encodeCopyFail,
  encodeFlush,
  encodeSync,
} from "./protocol/encode.ts"
import type { BackendMessage } from "./protocol/messages.ts"
import { countOf, toNotice, toPgError } from "./results.ts"

/** The most bytes in one message, so that a copy that stops does not first send a huge piece. */
const largestMessage = 256 * 1024
/**
 * How many bytes are sent before the program does something else. Data that is already in memory,
 * sent to a fast server, never waits by itself: an error of the server or a signal to stop would not
 * be seen before the end.
 */
const mostUnheard = 64 * 1024

/** The data of a copy. */
export interface CopyPieces {
  /** The next piece, or null after the last one. */
  next(): Promise<Buffer | null>
  /** The copy is over before its data. */
  close(): void
}

/** The pieces of a sequence, which is ended when the copy is over first. */
export function piecesOf(data: AsyncIterable<Buffer>): CopyPieces {
  let iterator: AsyncIterator<Buffer> | null = null
  /** Whether a piece can be left. */
  let isOpen = false
  return {
    next: async () => {
      iterator ??= data[Symbol.asyncIterator]()
      isOpen = false
      const step = await iterator.next()
      isOpen = step.done !== true
      return step.done === true ? null : step.value
    },
    close: () => {
      if (isOpen) {
        isOpen = false
        // Nobody waits for it: the copy is over, and has its own outcome.
        iterator?.return?.().catch(() => {})
      }
    },
  }
}

/**
 * A `COPY ... FROM STDIN` and the data it sends.
 *
 * The server ignores a Sync while it waits for data, and after an error it skips everything up to
 * one. So exactly one is sent: with what ends the data, or after an error that comes first.
 */
export class CopySender {
  readonly #channel: Channel
  readonly #request: Buffer
  readonly #pieces: CopyPieces
  readonly #onNotice: ((notice: Notice) => void) | undefined
  /** Whether the server takes data. */
  #taking = false
  #stopped = false
  /** Whether the Sync was sent, after which nothing may follow. */
  #ended = false
  /** What the server says at the end, such as `COPY 3`. */
  #command = ""
  /** What the server refused. */
  #refusal: Error | null = null
  /** What stopped us from sending, which says more than the error of the server about it. */
  #failure: Error | null = null

  /** Sends nothing yet. Throws a `RefusedError` for a text that cannot be sent. */
  constructor(
    channel: Channel,
    sql: string,
    pieces: CopyPieces,
    onNotice: ((notice: Notice) => void) | undefined,
  ) {
    this.#channel = channel
    this.#pieces = pieces
    this.#onNotice = onNotice
    this.#request = Buffer.concat([encodeCopy(sql), encodeFlush()])
  }

  /** Runs the statement to its end. Its result has no rows, and tells how many were added. */
  async run(): Promise<ResultSet> {
    if (this.#stopped) {
      throw cancelledError()
    }
    try {
      await this.#channel.exchange(this.#request, (message) => this.#handle(message))
    } finally {
      this.#ended = true
    }
    const failure = this.#failure ?? this.#refusal
    if (failure !== null) {
      throw failure
    }
    return {
      fields: [],
      rows: [],
      command: this.#command,
      rowCount: countOf(this.#command),
      notices: [],
    }
  }

  /**
   * Gives up the data that was not sent. Returns whether the server was told so, which ends the copy
   * unless it is waiting for something else than data, such as a lock.
   */
  stop(): boolean {
    this.#stopped = true
    if (!this.#taking || this.#ended) {
      return false
    }
    this.#end(encodeCopyFail("The copy was cancelled."))
    return true
  }

  /** Takes the next message of the server. Returns true for the last one. */
  #handle(message: BackendMessage): boolean {
    switch (message.type) {
      case "copyInResponse":
        this.#taking = true
        if (message.formats.format === "binary") {
          this.#fail(binaryError())
        } else if (this.#stopped) {
          this.stop()
        } else {
          void this.#sendData()
        }
        break
      case "commandComplete":
        this.#command = message.command
        this.#end(null)
        break
      case "errorResponse":
        this.#refusal ??= toPgError(message.fields)
        this.#end(null)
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

  /** Never rejects. It can outlive the copy, until the caller gives the piece it was asked for. */
  async #sendData(): Promise<void> {
    /** The bytes sent since the program last read its sockets. */
    let unheard = 0
    try {
      let piece = await this.#pieces.next()
      while (piece !== null && !this.#ended) {
        for (let at = 0; at < piece.length && !this.#ended; at += largestMessage) {
          const part = piece.subarray(at, at + largestMessage)
          await this.#channel.send(encodeCopyData(part))
          unheard += part.length
          if (unheard >= mostUnheard) {
            unheard = 0
            await nextTurn()
          }
        }
        piece = this.#ended ? null : await this.#pieces.next()
      }
      this.#end(encodeCopyDone())
    } catch (error) {
      this.#fail(error instanceof Error ? error : new Error(String(error)))
    }
    this.#pieces.close()
  }

  /** Gives up because of an error of ours, unless the copy is over. The server is not told which. */
  #fail(error: Error): void {
    if (!this.#ended) {
      this.#failure = error
      this.#end(encodeCopyFail("The data could not be read."))
    }
  }

  /** Sends the Sync once, after what ends the data if the server still waits for it. */
  #end(last: Buffer | null): void {
    if (!this.#ended) {
      this.#ended = true
      this.#channel.write(last === null ? encodeSync() : Buffer.concat([last, encodeSync()]))
    }
  }
}
