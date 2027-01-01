// One tunnel: an `ssh` that forwards a port of this machine, from its start to its end. "SSH tunnels" in
// `docs/spec.md` says why it is started this way.
import { type ChildProcess, spawn } from "node:child_process"
import { createServer } from "node:net"
import { type ConnectionError, cancelledError } from "../core/errors.ts"
import { sshArguments } from "./arguments.ts"
import { endedSshError, missingSshError, refusedForwardError, slowSshError } from "./messages.ts"
import type { SshServer } from "./server.ts"

/** What a tunnel joins: an SSH server, and a database as that server sees it. */
export interface TunnelTarget {
  readonly server: SshServer
  /** One that `isTunnelHost` accepts. */
  readonly host: string
  readonly port: number
}

/** How `ssh` is started. Tests replace some of it. */
export interface TunnelSettings {
  /** The program, and what comes before the arguments of `ssh`. */
  readonly command: readonly string[]
  /** How long a tunnel has to open when `ssh` cannot ask anything. */
  readonly limitMs: number
  /** Finds a port of 127.0.0.1 that nothing uses. */
  readonly findPort: () => Promise<number>
}

/** The `ssh` of the system. */
export const systemSsh: TunnelSettings = { command: ["ssh"], limitMs: 30_000, findPort: freePort }

/** How many ports are tried, when another program takes the one that was free a moment ago. */
const portTries = 3

/**
 * How often the program wakes up while `ssh` runs. With scriptc 0.6.0 on macOS, the native program can
 * miss the end of a child, and then sleeps until its next timer. Nobody waits for an open tunnel.
 */
const wakeMs = 50
const openWakeMs = 250

/** How long `ssh` has to end by itself, as it also ends its jumps. */
const endLimitMs = 2000

/** How long the last lines of an `ssh` that ended can take to arrive. */
const lastLinesMs = 1000

/** How long `ssh` has to say why the SSH server refused a connection. */
const refusalMs = 500

/** Enough for what `ssh` writes before it fails, which grows with each jump. */
const keptLength = 64 * 1024

/**
 * What `/bin/sh` runs: it becomes `ssh`, and leaves a reader on a pipe that this program holds. The
 * reader gets a line once `ssh` has ended. When this program disappears, it gets the end of the pipe
 * instead, and ends `ssh`.
 */
const watched = 'exec 3<&0; (read -r _ <&3 || kill $$) >/dev/null 2>&1 & exec "$@" </dev/null 3<&-'

/** Ctrl+C in a program that has the terminal, such as an external editor, is not for `ssh`. */
const withoutInterrupt = `trap '' INT; ${watched}`

/** Starts `ssh`, which can ask its questions in the terminal when `asks` is true. */
function start(command: readonly string[], asks: boolean): ChildProcess {
  const [program = "", ...args] = command
  if (process.platform === "win32") {
    return spawn(program, args, {
      stdio: [asks ? "inherit" : "ignore", "ignore", "pipe"],
      windowsHide: !asks,
    })
  }
  // `ssh` opens the terminal by itself to ask, so its input can be something else.
  return spawn("/bin/sh", ["-c", asks ? watched : withoutInterrupt, "sh", program, ...args], {
    stdio: ["pipe", "ignore", "pipe"],
  })
}

/** An `ssh` that runs. */
export class Tunnel {
  readonly port: number
  readonly #target: TunnelTarget
  readonly #child: ChildProcess
  /** Settles when `ssh` is gone. */
  readonly #gone: Promise<void>
  /** Settles when `ssh` can take connections, or is gone with its last lines read. */
  readonly #settled: Promise<void>
  /** The last part of what `ssh` wrote. It has the paths of keys: only sentences made from it go out. */
  #heard = ""
  #ready = false
  #ended = false
  #missing = false
  #status: number | null = null
  #waker: NodeJS.Timeout

  constructor(target: TunnelTarget, port: number, asks: boolean, command: readonly string[]) {
    this.port = port
    this.#target = target
    const forward = { localPort: port, host: target.host, port: target.port }
    const child = start([...command, ...sshArguments(target.server, forward, asks)], asks)
    this.#child = child
    this.#waker = setInterval(() => {}, wakeMs)

    let settle = () => {}
    this.#settled = new Promise<void>((resolve) => {
      settle = resolve
    })
    child.stderr?.on("data", (chunk: Buffer) => {
      this.#hear(chunk.toString("utf8"))
      if (this.#ready) {
        settle()
      }
    })
    // The shell can be gone before the line for its reader is written.
    child.stdin?.on("error", () => {})
    this.#gone = new Promise<void>((resolve) => {
      let lastLines: NodeJS.Timeout | undefined
      const end = (status: number | null) => {
        if (this.#ended) {
          return
        }
        this.#ended = true
        this.#status = status
        clearInterval(this.#waker)
        child.stdin?.end("\n")
        resolve()
        // A jump that outlives `ssh` for a moment keeps the pipe open. This timer also wakes the program.
        lastLines = setTimeout(settle, lastLinesMs)
      }
      const close = (status: number | null) => {
        end(status)
        clearTimeout(lastLines)
        settle()
      }
      child.on("exit", (status: number | null) => end(status))
      child.on("close", close)
      child.on("error", () => {
        // Also when a signal could not be sent: `exit` then follows.
        if (child.pid === undefined) {
          this.#missing = true
          close(null)
        }
      })
    })
  }

  /** Whether `ssh` is gone. */
  get ended(): boolean {
    return this.#ended
  }

  /** Whether `ssh` failed because another program took the port. */
  get portTaken(): boolean {
    // Not the line before it, whose reason depends on the system.
    return this.#heard.includes(`cannot listen to port: ${this.port}`)
  }

  /** Resolves when the port leads to the SSH server. Rejects with the reason when `ssh` ends before. */
  async untilReady(): Promise<void> {
    await this.#settled
    if (this.#ready && !this.#ended) {
      this.#wakeEvery(openWakeMs)
      return
    }
    throw this.#missing
      ? missingSshError()
      : endedSshError(this.#target.server, this.#heard, this.#status)
  }

  /**
   * Why the SSH server refused the last connection to the database, or null when `ssh` does not say it
   * soon. The client only sees a connection that closes, maybe before `ssh` writes the reason.
   */
  async refusal(): Promise<ConnectionError | null> {
    const { server, host, port } = this.#target
    const end = performance.now() + refusalMs
    for (;;) {
      const error = refusedForwardError(server, host, port, this.#heard)
      if (error !== null || this.#ended || performance.now() >= end) {
        return error
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 10))
    }
  }

  /** Ends `ssh`, and resolves when it is gone. */
  async end(): Promise<void> {
    if (this.#ended) {
      return
    }
    this.#wakeEvery(wakeMs)
    this.#child.kill()
    const timer = setTimeout(() => this.#child.kill("SIGKILL"), endLimitMs)
    await this.#gone
    clearTimeout(timer)
  }

  #hear(text: string): void {
    this.#heard = (this.#heard + text).slice(-keptLength)
    if (this.#ready) {
      // Only the last connection matters, and the reason of an older one would be wrong for it.
      const last = this.#heard.lastIndexOf(`debug1: Connection to port ${this.port} forwarding to `)
      this.#heard = this.#heard.slice(Math.max(last, 0))
      return
    }
    // Two lines. `ssh` writes the first one before it takes the port, and can then fail to. The `ssh` of
    // a jump writes the second one too, but earlier.
    const listening = `debug1: Local forwarding listening on 127.0.0.1 port ${this.port}.`
    const from = this.#heard.indexOf(listening)
    if (from !== -1 && this.#heard.includes("debug1: Entering interactive session.", from)) {
      this.#ready = true
      this.#heard = ""
    }
  }

  #wakeEvery(ms: number): void {
    clearInterval(this.#waker)
    this.#waker = setInterval(() => {}, ms)
  }
}

/**
 * Opens a tunnel, on another port when the first one is taken. Rejects with the reason of `ssh`, or as
 * cancelled when `signal` aborts first. In both cases, no `ssh` goes on.
 *
 * @param asks whether `ssh` can ask its questions in the terminal. It then has no limit of time.
 */
export async function openTunnel(
  target: TunnelTarget,
  asks: boolean,
  signal: AbortSignal,
  settings: TunnelSettings = systemSsh,
): Promise<Tunnel> {
  let tunnel: Tunnel | null = null
  // Why `ssh` was stopped. It is known at once, and the end of `ssh` only a moment later.
  let stopped: Error | null = null
  let reject = (_: Error) => {}
  const stopping = new Promise<never>((_, fail) => {
    reject = fail
  })
  const stop = (reason: Error) => {
    stopped ??= reason
    void tunnel?.end()
    reject(stopped)
  }
  const abort = () => stop(cancelledError())
  const timer = asks
    ? undefined
    : setTimeout(() => stop(slowSshError(target.server, settings.limitMs)), settings.limitMs)
  signal.addEventListener("abort", abort)

  const open = async (): Promise<Tunnel> => {
    for (let triesLeft = portTries - 1; ; triesLeft--) {
      const port = await settings.findPort()
      if (stopped !== null) {
        throw stopped
      }
      const started = new Tunnel(target, port, asks, settings.command)
      tunnel = started
      try {
        await started.untilReady()
        return started
      } catch (error) {
        if (triesLeft === 0 || stopped !== null || !started.portTaken) {
          throw error
        }
      }
    }
  }

  try {
    if (signal.aborted) {
      throw cancelledError()
    }
    return await Promise.race([open(), stopping])
  } finally {
    clearTimeout(timer)
    signal.removeEventListener("abort", abort)
  }
}

/** A port of 127.0.0.1 that nothing used a moment ago. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      const port = address === null || typeof address === "string" ? 0 : address.port
      server.close(() => resolve(port))
    })
  })
}
