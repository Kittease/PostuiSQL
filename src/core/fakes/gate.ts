import { cancelledError } from "../errors.ts"

/** Aborts `controller` when `signal` aborts. The returned function stops following it. */
export function follow(controller: AbortController, signal: AbortSignal | undefined): () => void {
  if (signal === undefined) {
    return () => {}
  }
  if (signal.aborted) {
    controller.abort()
  }
  const abort = () => controller.abort()
  signal.addEventListener("abort", abort)
  return () => signal.removeEventListener("abort", abort)
}

/** Waits for `promise`, or rejects as cancelled as soon as `signal` aborts. */
export async function orAborted(promise: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (signal === undefined) {
    return promise
  }
  if (signal.aborted) {
    throw cancelledError()
  }
  let abort = () => {}
  const aborted = new Promise<void>((_, reject) => {
    abort = () => reject(cancelledError())
    signal.addEventListener("abort", abort)
  })
  try {
    await Promise.race([promise, aborted])
  } finally {
    signal.removeEventListener("abort", abort)
  }
}

/** Lets a test decide when the calls to a fake answer, and whether they fail. */
export class Gate {
  private nextErrors: Error[] = []
  private pausedUntil: Promise<void> | null = null
  private unpause: () => void = () => {}

  /** Makes the next call reject with `error`. Called twice, makes the next two calls fail. */
  failNext(error: Error): void {
    this.nextErrors.push(error)
  }

  /** Makes calls wait until `resume`, to see the app while it loads. */
  pause(): void {
    if (this.pausedUntil === null) {
      this.pausedUntil = new Promise<void>((resolve) => {
        this.unpause = resolve
      })
    }
  }

  /** Lets the waiting calls go on, and the next ones through. */
  resume(): void {
    this.pausedUntil = null
    this.unpause()
  }

  /** What every call goes through before it answers. */
  protected async pass(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      throw cancelledError()
    }
    if (this.pausedUntil !== null) {
      await orAborted(this.pausedUntil, signal)
    }
    const failure = this.nextErrors.shift()
    if (failure !== undefined) {
      throw failure
    }
  }
}
