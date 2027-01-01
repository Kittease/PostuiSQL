import type { Portal, PortalPage, RequestOptions } from "../core/connection.ts"
import { ConnectionError, RefusedError } from "../core/errors.ts"
import type { Requests } from "../core/requests.ts"
import type { Field, Notice, Value } from "../core/result.ts"
import { Turns } from "../core/turns.ts"
import type { Channel } from "./channel.ts"
import {
  encodeBind,
  encodeClose,
  encodeCopyFail,
  encodeDescribe,
  encodeExecute,
  encodeFlush,
  encodeParse,
  encodeSync,
} from "./protocol/encode.ts"
import type { BackendMessage } from "./protocol/messages.ts"
import { copyRefusal, ResultCollector, toNotice } from "./results.ts"
import type { CodecRegistry } from "./types/index.ts"
import { PendingValues } from "./values.ts"

/** One name is enough: a portal keeps the connection for itself. It is seen in `pg_cursors`. */
const portalName = "postuisql"
/** The protocol counts rows on 32 bits. */
const maxRows = 2 ** 31 - 1

/**
 * Ends the exchange of a portal, wherever it stands. The first Sync ends the statement, and also
 * what the server skips after an error. The answer to Close then marks the last `readyForQuery`:
 * an error may come with one more than expected, which would pass for the end of the next request.
 */
const ending = Buffer.concat([encodeSync(), encodeClose("portal", portalName), encodeSync()])

/**
 * A statement whose rows stay on the server until they are asked for.
 *
 * Outside of a transaction block, a Sync would drop the portal. So everything from the start of
 * the statement to its end is one exchange, where the server is told to answer with Flush.
 */
export class ServerPortal implements Portal {
  /**
   * Settles when the connection is free for another request. It never does if `open` was not
   * called.
   */
  readonly released: Promise<void>
  readonly #channel: Channel
  readonly #requests: Requests
  readonly #values: PendingValues | null
  readonly #first: Buffer
  readonly #onNotice: ((notice: Notice) => void) | undefined
  readonly #results = new ResultCollector()
  readonly #turns = new Turns()
  #release = () => {}
  #fields: readonly Field[] = []
  #command: string | null = null
  /** How many rows the server sent. */
  #rowCount = 0
  #bound = false
  /** Whether the server is working for us, rather than waiting for the next page. */
  #working = false
  #wake = () => {}
  /** Settles when the last request to cancel is delivered. */
  #settled: Promise<void> = Promise.resolve()
  #ending: "no" | "wanted" | "sent" = "no"
  #portalClosed = false
  #over = false
  #failure: Error | null = null
  /** Whether the caller knows the failure. */
  #reported = false

  /** Sends nothing yet. Throws a `RefusedError` for a text that cannot be sent. */
  constructor(
    channel: Channel,
    requests: Requests,
    sql: string,
    params: readonly Value[],
    types: CodecRegistry,
    onNotice?: (notice: Notice) => void,
  ) {
    this.#channel = channel
    this.#onNotice = onNotice
    this.#requests = requests
    this.#values = PendingValues.needed(sql, params) ? new PendingValues(params, types) : null
    this.#first = Buffer.concat([
      encodeParse("", sql),
      this.#values === null ? bind([]) : encodeDescribe("statement", ""),
      encodeFlush(),
    ])
    this.released = new Promise<void>((resolve) => {
      this.#release = resolve
    })
  }

  get fields(): readonly Field[] {
    return this.#fields
  }

  get command(): string | null {
    return this.#command
  }

  /**
   * Prepares the statement, and runs it if it returns no rows. It must be the turn of the portal
   * on the connection, until `released`.
   */
  async open(options: RequestOptions): Promise<void> {
    let started = false
    try {
      await this.#work(options, () => {
        started = true
        this.#channel
          .exchange(this.#first, (message) => this.#handle(message))
          .then(
            () => this.#finish(null),
            (error: unknown) => this.#finish(toError(error)),
          )
      })
    } catch (error) {
      if (!started) {
        this.#ending = "sent"
        this.#finish(null)
      }
      throw this.#fail(error)
    }
  }

  async fetch(limit: number, options: RequestOptions = {}): Promise<PortalPage> {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RefusedError(`A page cannot have ${limit} rows. Ask for a whole number, 1 or more.`)
    }
    const endTurn = await this.#turns.take()
    try {
      if (this.#failure !== null) {
        throw this.#failure
      }
      if (this.#ending !== "no") {
        return { rows: [], done: true }
      }
      await this.#work(options, () => {
        const execute = encodeExecute(portalName, Math.min(limit, maxRows))
        this.#channel.write(Buffer.concat([execute, encodeFlush()]))
      })
      return { rows: this.#results.takeRows(), done: this.#over }
    } catch (error) {
      throw this.#fail(error)
    } finally {
      endTurn()
    }
  }

  async close(): Promise<void> {
    // A page that is being read rejects, and tells what goes wrong.
    const reading = this.#working
    if (reading && this.#ending === "no") {
      this.#end()
      try {
        await this.#requests.cancel()
      } catch {
        // The server could not be asked: the page is read to its end.
      }
    }
    this.#end()
    await this.released
    const failure = this.#failure
    if (failure === null || this.#reported || reading) {
      return
    }
    this.#reported = true
    if (!(failure instanceof ConnectionError && failure.problem === "closed")) {
      throw failure
    }
  }

  /** Has the server work until it pauses with a page, or until the end of the exchange. */
  async #work(options: RequestOptions, begin: () => void): Promise<void> {
    const { outcome, settled } = this.#requests.start(options, async () => {
      await new Promise<void>((resolve) => {
        this.#wake = resolve
        this.#working = true
        begin()
      })
      if (this.#failure !== null) {
        throw this.#failure
      }
    })
    this.#settled = settled
    await outcome
    await settled
  }

  /** Takes the next message of the server. Returns true for the last one. */
  #handle(message: BackendMessage): boolean {
    if (message.type === "noticeResponse") {
      this.#onNotice?.(toNotice(message.fields))
      return false
    }
    this.#results.add(message)
    this.#bind(message)
    switch (message.type) {
      case "bindComplete":
        this.#bound = true
        break
      case "rowDescription":
        // The first one describes the statement, when it has parameters.
        if (this.#bound) {
          this.#fields = message.fields
          this.#pause()
        }
        break
      case "noData":
        if (this.#bound) {
          this.#channel.write(Buffer.concat([encodeExecute(portalName, 0), encodeFlush()]))
        }
        break
      case "copyInResponse":
        this.#channel.write(encodeCopyFail(copyRefusal))
        break
      case "dataRow":
        this.#rowCount++
        break
      case "portalSuspended":
        this.#pause()
        break
      case "commandComplete":
        this.#command = this.#wholeCommand(message.command)
        this.#sendEnding()
        break
      case "emptyQueryResponse":
        this.#command = ""
        this.#sendEnding()
        break
      case "errorResponse":
        this.#sendEnding()
        break
      case "closeComplete":
        this.#portalClosed = true
        break
      case "readyForQuery":
        return this.#portalClosed
      default:
        break
    }
    return false
  }

  /** Corrects the count of a command tag: the server only counts the rows of the last page. */
  #wholeCommand(command: string): string {
    return this.#rowCount === 0 ? command : command.replace(/ \d+$/, ` ${this.#rowCount}`)
  }

  /** Sends the values once the server told their types. */
  #bind(message: BackendMessage): void {
    try {
      const values = this.#values?.take(message) ?? null
      if (values !== null) {
        this.#channel.write(Buffer.concat([bind(values), encodeFlush()]))
      }
    } catch (error) {
      if (!(error instanceof RefusedError)) {
        throw error
      }
      this.#results.refuse(error)
      this.#sendEnding()
    }
  }

  /** The server waits for us. */
  #pause(): void {
    if (this.#ending === "wanted") {
      this.#sendEnding()
      return
    }
    this.#working = false
    this.#wake()
  }

  /** Drops the rows that are left, as soon as the server waits for us. */
  #end(): void {
    if (this.#ending !== "no") {
      return
    }
    if (this.#working) {
      this.#ending = "wanted"
    } else {
      this.#sendEnding()
    }
  }

  #sendEnding(): void {
    if (this.#ending !== "sent") {
      this.#ending = "sent"
      this.#channel.write(ending)
    }
  }

  /** The exchange is over. */
  #finish(failure: Error | null): void {
    this.#over = true
    this.#working = false
    this.#failure ??= failure ?? this.#refusal()
    this.#wake()
    void this.#settled.then(this.#release)
  }

  /** The error of the statement, if any. */
  #refusal(): Error | null {
    try {
      this.#results.finish()
      return null
    } catch (error) {
      return toError(error)
    }
  }

  /** Ends the portal after an error, which it returns for the caller. */
  #fail(error: unknown): Error {
    const failure = toError(error)
    this.#failure = failure
    this.#reported = true
    this.#end()
    return failure
  }
}

/** Creates the portal and asks for its fields. */
function bind(values: readonly Value[]): Buffer {
  return Buffer.concat([encodeBind(portalName, "", values), encodeDescribe("portal", portalName)])
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}
