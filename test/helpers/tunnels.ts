// What the tests of SSH tunnels share: a program in the place of `ssh`, and what it did.
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { TestContext } from "node:test"
import { fileURLToPath } from "node:url"
import { isRunning } from "../../scripts/slots.ts"
import { systemSsh, type TunnelSettings } from "../../src/ssh/tunnel.ts"
import { endProcess } from "./processes.ts"

/** The command of the program that takes the place of `ssh`. Its modes and its folder follow. */
export const fakeSsh: readonly string[] = [
  process.execPath,
  fileURLToPath(new URL("fake-ssh.ts", import.meta.url)),
]

/** It only catches a hang. */
const hangMs = 60_000

/** Waits until something is true. */
export async function until(what: string, isTrue: () => boolean): Promise<void> {
  const end = performance.now() + hangMs
  while (!isTrue()) {
    assert.ok(performance.now() < end, `Waited too long: ${what}.`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/** Waits for a process to be gone. */
export async function untilGone(pid: number): Promise<void> {
  await until(`process ${pid} is gone`, () => !isRunning(pid))
}

/** What a server of this machine writes before it closes. */
export function readFrom(port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = ""
    const socket = connect(port, "127.0.0.1")
    socket.setEncoding("utf8").on("data", (part: string) => {
      text += part
    })
    socket.on("error", reject)
    socket.on("close", () => resolve(text))
  })
}

/** A folder where the program that takes the place of `ssh` says what it did. */
export class SshFolder {
  readonly path: string

  constructor(path: string) {
    this.path = path
  }

  /** The process id of each start. */
  get pids(): number[] {
    return this.#linesOf("starts").map((line) => Number.parseInt(line, 10))
  }

  /** The arguments of each start. */
  get args(): string[] {
    return this.#linesOf("starts").map((line) => line.slice(line.indexOf(" ") + 1))
  }

  /** Waits for a start, counted from 1, to do what its mode says, and gives its process id. */
  async reached(start: number): Promise<number> {
    // Not a count of the lines: one that is ended as soon as its tunnel is open may not write its own.
    await until(`start ${start} of ssh does what it must`, () =>
      this.#linesOf("reached").includes(String(this.pids[start - 1])),
    )
    return this.pids[start - 1] ?? 0
  }

  /** Lets a `slow` one go on. */
  letGo(): void {
    writeFileSync(join(this.path, "go"), "")
  }

  #linesOf(name: string): string[] {
    const file = join(this.path, name)
    const text = existsSync(file) ? readFileSync(file, "utf8") : ""
    // The last line can be there in part.
    return text.split("\n").slice(0, -1)
  }
}

/** Settings that start the other program, and what it does. No process is left after the test. */
export function useFakeSsh(
  t: TestContext,
  modes: string,
  settings: Partial<TunnelSettings> = {},
): { settings: TunnelSettings; ssh: SshFolder } {
  const folder = mkdtempSync(join(tmpdir(), "postuisql-ssh-"))
  const ssh = new SshFolder(folder)
  t.after(async () => {
    for (const pid of ssh.pids) {
      endProcess(pid)
      await untilGone(pid)
    }
    rmSync(folder, { recursive: true, force: true, maxRetries: 10 })
  })
  const command = [...fakeSsh, modes, folder]
  // The limit of time of a test must not depend on the load of the machine.
  return { ssh, settings: { ...systemSsh, limitMs: hangMs, command, ...settings } }
}
