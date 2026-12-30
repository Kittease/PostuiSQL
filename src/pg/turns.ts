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

function orAborted(promise: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (signal === undefined) {
    return promise
  }
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(cancelledError())
      return
    }
    const abort = () => reject(cancelledError())
    signal.addEventListener("abort", abort)
    void promise.then(() => {
      signal.removeEventListener("abort", abort)
      resolve()
    })
  })
}
