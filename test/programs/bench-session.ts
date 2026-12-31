// The interface as the benchmarks run it: on the real services, with a keyboard and a screen in
// memory in place of those of the terminal. Everything else is what users get, down to the bytes of
// each frame.
//
// `npm run guard` also compiles this file with the sources of v0.1.0: it can only use what they have.
import { performance } from "node:perf_hooks"
import type { TerminalInput, TerminalOutput } from "tui"
import { serverOf } from "../../src/launch.ts"
import { createServices } from "../../src/services.ts"
import { type AppShell, createApp } from "../../src/ui/app.ts"
import { openTable } from "../../src/ui/open-table.ts"
import { openStart } from "../../src/ui/start.ts"
import { openTerminal, type TerminalSession } from "../../src/ui/terminal.ts"

/** The rows of `audit.events` in the seed. */
export const tableRows = 1_000_000

class Keyboard implements TerminalInput {
  readonly isTTY = false
  private listener: (chunk: Uint8Array) => void = () => {}

  on(_event: "data", listener: (chunk: Uint8Array) => void): void {
    this.listener = listener
  }

  off(): void {
    this.listener = () => {}
  }

  resume(): void {}

  pause(): void {}

  /** Gives the app what a terminal sends for a key. */
  send(text: string): void {
    this.listener(new TextEncoder().encode(text))
  }
}

class Screen implements TerminalOutput {
  readonly isTTY = true
  readonly columns = 160
  readonly rows = 50
  /** When the last bytes were written. */
  writtenAt = 0
  /** How many times something was written. */
  writes = 0

  write(): void {
    this.writes++
    this.writtenAt = performance.now()
  }

  on(): void {}

  off(): void {}
}

export const turn = () => new Promise<void>((resolve) => setImmediate(resolve))
export const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * Lets time pass without sleeping. While a program sleeps between two short moments of work, the
 * system slows its processor down or moves it to a slower one: the same letter, with as many cycles,
 * then took from 1.5 to 2.7 ms, and that changed from one minute to the next.
 */
export async function awake(ms: number): Promise<void> {
  const end = performance.now() + ms
  while (performance.now() < end) {
    await turn()
  }
}

/** The interface, connected to a server. */
export class Session {
  readonly app: AppShell
  readonly keyboard = new Keyboard()
  readonly screen = new Screen()
  private readonly terminal: TerminalSession

  constructor(app: AppShell) {
    this.app = app
    const { view, keys } = app
    const { keyboard: input, screen: output } = this
    this.terminal = openTerminal({ view, keys, input, output, mouse: false, colors: "truecolor" })
    app.start(this.terminal)
  }

  /** Presses a key, and returns the milliseconds until its frame was written. */
  async press(text: string): Promise<number> {
    const { keyboard, screen } = this
    const before = screen.writes
    const start = performance.now()
    // The key is handled and the frame drawn here, then its bytes are written in the next turn.
    keyboard.send(text)
    await turn()
    if (screen.writes === before) {
      throw new Error(`The key ${JSON.stringify(text)} drew nothing.`)
    }
    return screen.writtenAt - start
  }

  /** Waits until `ready` is true. */
  async until(what: string, ready: () => boolean): Promise<void> {
    const end = performance.now() + 120_000
    while (!ready()) {
      if (performance.now() > end) {
        const said = this.app.state.notifications.map(({ message }) => message).join(" ")
        throw new Error(`Waited two minutes for ${what}. ${said}`)
      }
      // Not a timer: its millisecond would count in what is measured.
      await turn()
    }
  }

  async close(): Promise<void> {
    this.terminal.stop()
    this.app.detach()
    await this.app.idle()
  }
}

export async function open(url: string): Promise<Session> {
  const services = createServices({
    projectDir: undefined,
    warn: (message) => {
      throw new Error(message)
    },
  })
  const session = new Session(createApp(services, "dark", await services.config.settings()))
  const { app } = session
  app.run(() => openStart(app, { kind: "server", server: serverOf(url) }))
  await session.until("the connection", () => app.state.profile !== null)
  await app.idle()
  return session
}

/** Opens `audit.events` and waits for its first rows. */
export async function openEvents(session: Session): Promise<void> {
  const { app } = session
  app.run(async () => openTable(app, { schema: "audit", name: "events" }))
  await session.until("the rows", () => app.state.grid?.rowAt(0) !== undefined)
}
