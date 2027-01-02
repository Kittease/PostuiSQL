// Opens SSH tunnels with another program in the place of `ssh`, for test/tunnels-native.test.ts:
//
//   tunnels.ts compare <folder> <command>...   prints what a tunnel does from its start to its end
//   tunnels.ts hold <folder> <command>...      holds three tunnels, and waits until it is stopped
//
// The command is the one of the other program: the arguments of `test/helpers/fake-ssh.ts` follow.
import "../helpers/whole-runtime.ts"
import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { connect, createServer } from "node:net"
import { join } from "node:path"
import { makeFolder } from "../../src/config/disk.ts"
import { ConnectionError, isCancelled } from "../../src/core/errors.ts"
import { systemSsh, type TunnelSettings, type TunnelTarget } from "../../src/ssh/tunnel.ts"
import { Tunnels } from "../../src/ssh/tunnels.ts"
import { timeLimit } from "../helpers/speed.ts"

const [, , what = "", folder = "", ...command] = process.argv
const server = { user: null, host: "bastion", port: null }
const target: TunnelTarget = { server, host: "db.internal", port: 5432 }

/** The start of `ssh` with its modes, in a folder that has their name. */
function settingsOf(modes: string): TunnelSettings {
  const directory = folderOf(modes)
  makeFolder(directory, 0o700)
  const { findPort } = systemSsh
  return { command: [...command, modes, directory], limitMs: 60_000, findPort }
}

function folderOf(modes: string): string {
  return join(folder, modes.replaceAll(",", "-"))
}

/** The process id of each `ssh` that started. */
function pidsOf(modes: string): number[] {
  const text = readFileSync(join(folderOf(modes), "starts"), "utf8")
  return text
    .split("\n")
    .slice(0, -1)
    .map((line) => Number.parseInt(line, 10))
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function untilReached(modes: string): Promise<void> {
  for (;;) {
    try {
      if (readFileSync(join(folderOf(modes), "reached"), "utf8").endsWith("\n")) {
        return
      }
    } catch {
      // It did not start yet.
    }
    await wait(10)
  }
}

/**
 * Whether the system still knows a process. Natively on Windows, that is also true for one that ended, as
 * long as another program has a handle on it: scriptc 0.6.0 only opens the process, where Node also reads
 * whether it ended. So a true answer just after the end proves nothing: wait with `untilGone`.
 */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Waits for a process to be gone, and gives up after a time that only a process that stays can take. */
async function untilGone(pid: number): Promise<void> {
  const end = performance.now() + timeLimit(5000)
  while (isRunning(pid) && performance.now() < end) {
    await wait(10)
  }
}

/** How many of these `ssh` stay. */
async function leftOf(modes: string): Promise<number> {
  const pids = pidsOf(modes)
  for (const pid of pids) {
    await untilGone(pid)
  }
  return pids.filter(isRunning).length
}

/** Connects, and says which start of `ssh` answers, counted from 1. */
function answerOf(port: number, modes: string): Promise<string> {
  return new Promise((resolve) => {
    let text = ""
    const socket = connect(port, "127.0.0.1")
    socket.on("data", (chunk: Buffer) => {
      text += chunk.toString("utf8")
    })
    socket.on("error", () => {})
    socket.on("close", () => {
      resolve(text === "" ? "closed" : `ssh ${pidsOf(modes).indexOf(Number(text)) + 1}`)
    })
  })
}

function describe(error: unknown): string {
  if (isCancelled(error)) {
    return "cancelled"
  }
  return error instanceof ConnectionError ? `${error.problem}: ${error.message}` : String(error)
}

/** What a tunnel that does not open says. */
async function failureOf(settings: TunnelSettings, signal?: AbortSignal): Promise<string> {
  try {
    await new Tunnels(settings).open(target, { signal })
    return "it opened"
  } catch (error) {
    return describe(error)
  }
}

async function compare(): Promise<void> {
  const tunnels = new Tunnels(settingsOf("open"))
  const one = await tunnels.open(target)
  const two = await tunnels.open(target)
  const port = await one.port()
  console.log(`shared: ${port === (await two.port())}, ${pidsOf("open").length} ssh`)
  await one.close()
  console.log(`after the first close: ${await answerOf(port, "open")}`)
  const [first = 0] = pidsOf("open")
  process.kill(first)
  await untilGone(first)
  while (pidsOf("open").length === 1) {
    await wait(10)
    await two.port()
  }
  const reopened = await two.port()
  console.log(`after its end: ${await answerOf(reopened, "open")}`)
  await two.close()
  if (process.platform !== "win32") {
    // At once, as `close` waits for the end.
    console.log(`left: ${pidsOf("open").filter(isRunning).length}`)
  } else {
    console.log(`left: ${await leftOf("open")}`)
  }
  console.log(`after the last close: ${await answerOf(reopened, "open")}`)

  // The same mode several times gives each case a folder of its own.
  const refusing = new Tunnels(settingsOf("open,open"))
  const closed = await refusing.open({ server, host: "db.internal", port: 1 })
  console.log(`a closed port: ${await answerOf(await closed.port(), "open,open")}`)
  console.log(describe(await closed.refusal()))
  await closed.close()

  const other = createServer()
  await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", () => resolve()))
  const address = other.address()
  const taken = address === null || typeof address === "string" ? 0 : address.port
  let tries = 0
  const again = settingsOf("open,open,open")
  const held = await new Tunnels({
    command: again.command,
    limitMs: again.limitMs,
    findPort: async () => {
      tries++
      return tries < 3 ? taken : again.findPort()
    },
  }).open(target)
  console.log(`taken twice: ${await answerOf(await held.port(), "open,open,open")}`)
  await held.close()
  other.close()

  console.log(await failureOf(settingsOf("login")))
  const { findPort } = systemSsh
  const missing = { command: ["postuisql-has-no-such-program"], limitMs: 60_000, findPort }
  console.log(await failureOf(missing))

  const abort = new AbortController()
  const silent = failureOf(settingsOf("silent"), abort.signal)
  await untilReached("silent")
  abort.abort()
  console.log(await silent)
  const slow = settingsOf("silent,silent")
  console.log(await failureOf({ command: slow.command, limitMs: 1500, findPort }))
  console.log(`left: ${(await leftOf("silent")) + (await leftOf("silent,silent"))}`)
}

/** Holds two tunnels that ask nothing, and one that can. */
async function hold(): Promise<void> {
  process.on("SIGINT", () => {})
  const silent = new Tunnels(settingsOf("open"))
  await silent.open(target)
  await silent.open({ server, host: "db.internal", port: 5433 })
  await new Tunnels(settingsOf("open,open")).open(target, { asks: true })
  let other = 0
  if (process.platform !== "win32") {
    // It outlives this program, and must not keep what tells that this program is gone.
    other = spawn("sleep", ["600"], { stdio: "ignore" }).pid ?? 0
  }
  const pids = { silent: pidsOf("open"), asking: pidsOf("open,open"), other }
  console.log(JSON.stringify(pids))
  for (;;) {
    await wait(1000)
  }
}

await (what === "hold" ? hold() : compare())
