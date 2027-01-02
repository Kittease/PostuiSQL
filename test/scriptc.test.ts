// How scriptc is run when the compiles of several checkouts queue, with compilers that never end.
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, test } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { readJobs } from "../scripts/limits.ts"
import { compileInSlot } from "../scripts/scriptc.ts"
import { isRunning, takeSlot } from "../scripts/slots.ts"
import { buildOnce, runBuild } from "./helpers/native-app.ts"
import { endProcess } from "./helpers/processes.ts"

const temporary = mkdtempSync(join(tmpdir(), "postuisql-scriptc-"))

after(() => rmSync(temporary, { recursive: true, force: true, maxRetries: 10 }))

/** Long enough for two programs of Node to start on a busy machine. */
const shortMs = 5_000
const givenUp = "scriptc did not end in 5 seconds, so it was given up: it seems to hang."

/**
 * A compiler that never ends. As the launcher of scriptc, it starts a second program, which ignores
 * the signals that it can. It writes the numbers of both in a file.
 */
const endless = `const { spawn } = require("node:child_process")
  const second = 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'
  const { pid } = spawn(process.execPath, ["--eval", second], { stdio: "inherit" })
  require("node:fs").writeFileSync(process.argv[1], JSON.stringify([process.pid, pid]))
  setInterval(() => {}, 1000)`

function pidsIn(file: string): number[] {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []
}

/** Waits for a process to be gone: the system can need a moment after it was killed. */
async function gone(pid: number): Promise<void> {
  const end = performance.now() + 60_000
  while (isRunning(pid)) {
    assert.ok(performance.now() < end, `the process ${pid} still runs`)
    await sleep(10)
  }
}

describe("the limit of a compile, with slots", { concurrency: readJobs() ?? true }, () => {
  test("one that never ends fails and says so, leaves nothing running and gives its slot back", async (t) => {
    const queue = { slots: 1, directory: join(temporary, "alone") }
    const file = join(temporary, "alone.json")
    t.after(() => {
      for (const pid of pidsIn(file)) {
        endProcess(pid)
      }
    })
    await assert.rejects(compileInSlot(queue, ["--eval", endless, file], "pipe", shortMs), {
      message: givenUp,
    })
    const pids = pidsIn(file)
    assert.equal(pids.length, 2, "the programs did not start in time")
    await Promise.all(pids.map(gone))
    assert.deepEqual(readdirSync(queue.directory), [])
  })

  test("all who wait for the app get the same message when its build never ends", async () => {
    // What scripts/build.ts does: it prints the message and fails.
    const module = new URL("../scripts/scriptc.ts", import.meta.url).href
    const queue = { slots: 1, directory: join(temporary, "shared-queue") }
    const build = join(temporary, "build.ts")
    writeFileSync(
      build,
      `import { compileInSlot } from ${JSON.stringify(module)}
      const program = ["--eval", "setInterval(() => {}, 1000)"]
      try {
        await compileInSlot(${JSON.stringify(queue)}, program, "inherit", ${shortMs})
      } catch (error) {
        console.error(error.message)
        process.exit(1)
      }`,
    )
    let builds = 0
    const ask = () =>
      buildOnce(join(temporary, "shared"), () => {
        builds++
        return runBuild([build], 300_000)
      })
    const answers = await Promise.allSettled([ask(), ask(), ask()])
    assert.deepEqual(
      answers.map((answer) => answer.status === "rejected" && answer.reason.message),
      Array(3).fill(`The build failed.\n${givenUp}\n`),
    )
    assert.equal(builds, 1)
  })

  test("the wait for the slot does not count", async () => {
    const queue = { slots: 1, directory: join(temporary, "waiting") }
    const giveBack = await takeSlot(queue)
    let ended = false
    const program = ["--eval", 'console.log("compiled")']
    const compile = compileInSlot(queue, program, "pipe", shortMs).finally(() => {
      ended = true
    })
    await sleep(shortMs + 1_000)
    assert.equal(ended, false)
    giveBack()
    const { status, stdout } = await compile
    assert.deepEqual([status, stdout], [0, "compiled\n"])
  })
})

test("with slots, a signal reaches the compile, whose end is waited for", {
  skip: process.platform === "win32" && "Windows has no signals",
}, async () => {
  const queue = { slots: 1, directory: join(temporary, "signal") }
  const file = join(temporary, "ready")
  const program = `require("node:fs").writeFileSync(process.argv[1], "")
    setInterval(() => {}, 1000)`
  const compile = compileInSlot(queue, ["--eval", program, file], "pipe", 300_000)
  while (!existsSync(file)) {
    await sleep(10)
  }
  process.kill(process.pid, "SIGTERM")
  assert.equal((await compile).signal, "SIGTERM")
  assert.deepEqual(readdirSync(queue.directory), [])
})

test("with slots, scriptc is told to leave no server running, unless the user wants them", async (t) => {
  const names = ["SCRIPTC_CHECKER_SERVER", "SCRIPTC_CODEGEN_SERVER"] as const
  const before = names.map((name) => [name, process.env[name]] as const)
  t.after(() => {
    for (const [name, value] of before) {
      if (value === undefined) {
        delete process.env[name]
      } else {
        process.env[name] = value
      }
    }
  })
  const queue = { slots: 1, directory: join(temporary, "servers") }
  const program = `console.log(${names.map((name) => `process.env.${name}`).join(", ")})`
  const compile = () => compileInSlot(queue, ["--eval", program], "pipe", 60_000)
  for (const name of names) {
    delete process.env[name]
  }
  assert.equal((await compile()).stdout, "0 0\n")
  process.env.SCRIPTC_CODEGEN_SERVER = "1"
  assert.equal((await compile()).stdout, "0 1\n")
})
