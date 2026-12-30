// The terminal the interface runs in, which it can lend to another program.
import { type AppOptions, runApp } from "tui"

/** The interface on a terminal. */
export interface TerminalSession {
  /** Draws again. Does nothing while the terminal is lent. */
  redraw: () => void
  /** Gives the terminal back for good. While it is lent, the interface does not come back. */
  stop: () => void
  /**
   * Gives the terminal back while `work` runs, for a program that needs it, then draws the
   * interface again, also when `work` fails.
   */
  lend: (work: () => Promise<void>) => Promise<void>
  /** Resolves when the interface is stopped. */
  done: () => Promise<void>
}

/** What an app needs to run in a terminal. */
export type TerminalAppOptions = AppOptions & Required<Pick<AppOptions, "input" | "output">>

/**
 * Runs an app in the terminal. It is the only place that starts one.
 *
 * @param options `input` and `output` have to be given, such as those of `standard-streams.ts`: on the
 * default ones, tui leaves its listeners, which would add up each time the terminal is lent.
 */
export function openTerminal(options: TerminalAppOptions): TerminalSession {
  let running: ReturnType<typeof runApp> | null = null
  let stopped = false
  let finish = () => {}
  const finished = new Promise<void>((resolve) => {
    finish = resolve
  })

  /** Takes the terminal, until the app stops or the terminal is lent. */
  function take(): void {
    const app = runApp(options)
    running = app
    void app.done().then(() => {
      // Null when the terminal is lent: the interface comes back.
      if (running !== null) {
        running = null
        finish()
      }
    })
  }

  take()
  return {
    redraw: () => running?.redraw(),
    stop: () => {
      stopped = true
      if (running === null) {
        finish()
      } else {
        running.stop()
      }
    },
    lend: async (work) => {
      const app = running
      if (app === null) {
        // Already lent, or stopped: there is nothing to give back or to take again.
        await work()
        return
      }
      running = null
      app.stop()
      await app.done()
      try {
        await work()
      } finally {
        if (!stopped) {
          take()
        }
      }
    },
    done: () => finished,
  }
}
