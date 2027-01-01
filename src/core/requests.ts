import type { RequestOptions } from "./connection.ts"
import { cancelledError, isCancelled, timedOutError } from "./errors.ts"

/** A longer delay would overflow the timer, which then fires at once. */
export const maxTimeoutMs = 2 ** 31 - 1

/** How long the server has to stop before it is asked again, at first and at most. */
const firstRetryMs = 250
const maxRetryMs = 4000

/** A request to cancel, which can reach the server until it is settled. */
export interface CancelRequest {
  /**
   * Resolves when the server has passed it on, whether or not something was running. Rejects with
   * a `ConnectionError` when the server cannot be reached, or takes too long.
   */
  readonly delivered: Promise<void>
  /**
   * Settles when the server can no longer receive it. A request that took too long may still be on
   * its way, and would stop whatever the session runs when it arrives.
   */
  readonly settled: Promise<void>
}

/** A request that was started. */
export interface StartedRequest<T> {
  /**
   * What the request gives. It rejects as cancelled when the server stopped it, and with the
   * reason when the server could not be asked to: the request then still runs.
   */
  readonly outcome: Promise<T>
  /**
   * Settles when another request can be sent. A cancellation on its way would stop that one, even
   * after we gave up on it.
   */
  readonly settled: Promise<void>
}

/** Keeps track of the request a connection is running, to stop it before its end. */
export class Requests {
  readonly #sendCancel: () => CancelRequest
  #running: Stopper | null = null

  /** @param sendCancel asks the server once to stop what the connection is doing. */
  constructor(sendCancel: () => CancelRequest) {
    this.#sendCancel = sendCancel
  }

  /**
   * Does `work`, one request to the server, and stops it when the signal or the time limit of
   * `options` says so. The previous request must be settled.
   *
   * @param onStop is called before the server is asked to stop, for a request that has something to do
   * by itself. It returns whether that should be enough: the server is then asked only if the request
   * is not over soon. It can be called again when the server could not be asked.
   */
  start<T>(
    options: RequestOptions,
    work: () => Promise<T>,
    onStop: () => boolean = () => false,
  ): StartedRequest<T> {
    if (options.signal?.aborted) {
      return { outcome: Promise.reject(cancelledError()), settled: Promise.resolve() }
    }
    const stopper = new Stopper(this.#sendCancel, onStop)
    this.#running = stopper
    const result = work()
    const finish = async () => {
      await stopper.finish()
      this.#running = null
    }
    return { outcome: limit(result, stopper, options), settled: result.then(finish, finish) }
  }

  /**
   * Stops the request that is running, if any. Resolves once it is over, and rejects when the
   * server cannot be asked.
   */
  async cancel(): Promise<void> {
    await this.#running?.stop()
  }
}

/** Follows `result`, and stops the request when `options` says so. */
function limit<T>(result: Promise<T>, stopper: Stopper, options: RequestOptions): Promise<T> {
  const { signal, timeoutMs = 0 } = options
  return new Promise<T>((resolve, reject) => {
    let timedOut = false
    const stop = () => {
      stopper.stop().catch(reject)
    }
    const expire = () => {
      timedOut = !stopper.stopping
      stop()
    }
    const timer = timeoutMs > 0 ? setTimeout(expire, Math.min(timeoutMs, maxTimeoutMs)) : undefined
    signal?.addEventListener("abort", stop)
    const cleanUp = () => {
      clearTimeout(timer)
      signal?.removeEventListener("abort", stop)
    }
    result.then(
      (value) => {
        cleanUp()
        resolve(value)
      },
      (error: unknown) => {
        cleanUp()
        reject(timedOut && isCancelled(error) ? timedOutError(timeoutMs) : error)
      },
    )
  })
}

/** Asks the server to stop one request until it is over. */
class Stopper {
  readonly #sendCancel: () => CancelRequest
  readonly #onStop: () => boolean
  #over = false
  #stopping: Promise<void> | null = null
  /** Settles when none of the cancellations sent so far can reach the server any more. */
  #sent: Promise<void> = Promise.resolve()
  /** Ends the wait before the next try. */
  #wake = () => {}

  constructor(sendCancel: () => CancelRequest, onStop: () => boolean) {
    this.#sendCancel = sendCancel
    this.#onStop = onStop
  }

  get stopping(): boolean {
    return this.#stopping !== null
  }

  /** Resolves once the request is over. Rejects when the server cannot be asked. */
  stop(): Promise<void> {
    this.#stopping ??= this.#askUntilOver(!this.#over && this.#onStop())
    return this.#stopping
  }

  /** Says that the request is over, and waits for the cancellations on their way. */
  async finish(): Promise<void> {
    this.#over = true
    this.#wake()
    const stopping = this.#stopping
    if (stopping !== null) {
      try {
        await stopping
      } catch {
        // Whoever asked to stop was told.
      }
    }
    await this.#sent
  }

  /**
   * Asking once is not enough: the server ignores it between two messages of a request, while it
   * waits for the second one.
   *
   * @param ending whether the request should end without the server being asked.
   */
  async #askUntilOver(ending: boolean): Promise<void> {
    let delay = firstRetryMs
    if (ending) {
      await this.#overWithin(delay)
    }
    while (!this.#over) {
      try {
        const { delivered, settled } = this.#sendCancel()
        const before = this.#sent
        this.#sent = settled.then(() => before)
        await delivered
      } catch (error) {
        if (this.#over) {
          return
        }
        // The next call tries again.
        this.#stopping = null
        throw error
      }
      await this.#overWithin(delay)
      delay = Math.min(delay * 2, maxRetryMs)
    }
  }

  #overWithin(delay: number): Promise<void> {
    return new Promise((resolve) => {
      if (this.#over) {
        resolve()
        return
      }
      const timer = setTimeout(resolve, delay)
      this.#wake = () => {
        clearTimeout(timer)
        resolve()
      }
    })
  }
}
