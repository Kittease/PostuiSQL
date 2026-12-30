import { cancelledError } from "../core/errors.ts"

/** A line of callers that use something one at a time, in the order they came. */
export class Turns {
  /** Settles when the last caller in line is done. */
  #last: Promise<void> = Promise.resolve()

  /**
   * Waits for the callers in front, then returns the function that ends the turn. Rejects as
   * cancelled when `signal` aborts first.
   */
  async take(signal?: AbortSignal): Promise<() => void> {
    const previous = this.#last
    let endTurn = () => {}
    this.#last = new Promise<void>((resolve) => {
      endTurn = resolve
    })
    try {
      await orAborted(previous, signal)
    } catch (error) {
      // Leaves the line, but those behind still have to wait for those in front.
      void previous.then(endTurn)
      throw error
    }
    return endTurn
  }
}

/** Waits for `promise`, or rejects as cancelled as soon as `signal` aborts. */
export function orAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) {
    return promise
  }
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(cancelledError())
    if (signal.aborted) {
      abort()
    }
    signal.addEventListener("abort", abort)
    const cleanUp = () => signal.removeEventListener("abort", abort)
    promise.then(
      (value) => {
        cleanUp()
        resolve(value)
      },
      (error: unknown) => {
        cleanUp()
        reject(error)
      },
    )
  })
}
