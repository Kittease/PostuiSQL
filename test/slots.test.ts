// The queue for the compiles of every checkout on this machine, with real processes.
import assert from "node:assert/strict"
import { type ChildProcess, spawn } from "node:child_process"
import {
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, test } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { readJobs } from "../scripts/limits.ts"
import { run } from "../scripts/run.ts"
import { takeSlot } from "../scripts/slots.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const holder = join(root, "test/fixtures/hold-slot.ts")
const temporary = mkdtempSync(join(tmpdir(), "postuisql-slots-"))
const started: ChildProcess[] = []

after(() => {
  for (const child of started) {
    child.kill("SIGKILL")
  }
  rmSync(temporary, { recursive: true, force: true })
})

/** A directory for the queue of one test, which does not exist yet. */
function newDirectory(): string {
  return join(mkdtempSync(join(temporary, "test-")), "queue")
}

function environment(slots: number, directory: string): NodeJS.ProcessEnv {
  return { ...process.env, POSTUISQL_SLOTS: String(slots), POSTUISQL_SLOTS_DIR: directory }
}

/** Starts a process that takes slots. `onLine` gets each line it prints. */
function hold(env: NodeJS.ProcessEnv, args: string[], onLine: (line: string) => void) {
  const child = spawn(process.execPath, [holder, ...args], {
    env,
    stdio: ["pipe", "pipe", "inherit"],
  })
  started.push(child)
  let rest = ""
  child.stdout.setEncoding("utf8").on("data", (text: string) => {
    const lines = (rest + text).split("\n")
    rest = lines.pop() ?? ""
    lines.forEach(onLine)
  })
  const ended = new Promise<number | null>((done) => child.on("close", done))
  return { child, ended }
}

/** Waits for something that must happen. The time limit of the test runner is the only one. */
async function until(condition: () => boolean): Promise<void> {
  while (!condition()) {
    await sleep(10)
  }
}

const patient = { timeout: 300_000 }

describe("the queue for compiles", { concurrency: readJobs() ?? true }, () => {
  test("2 slots are never held by more than 2 of 6 processes, and all of them finish", {
    ...patient,
  }, async () => {
    const directory = newDirectory()
    const log = join(temporary, "log")
    writeFileSync(log, "")
    // Each process writes to the end of one file, so that the order is that of the machine.
    const script = `import { appendFileSync } from "node:fs"
import { setTimeout as sleep } from "node:timers/promises"
import { readQueue } from ${JSON.stringify(new URL("../scripts/limits.ts", import.meta.url).href)}
import { takeSlot } from ${JSON.stringify(new URL("../scripts/slots.ts", import.meta.url).href)}
for (let count = 0; count < 4; count++) {
  const giveBack = await takeSlot(readQueue())
  appendFileSync(${JSON.stringify(log)}, "+")
  await sleep(30)
  appendFileSync(${JSON.stringify(log)}, "-")
  giveBack()
}`
    const options = { env: environment(2, directory), stdio: "pipe" } as const
    const ends = await Promise.all(
      Array.from({ length: 6 }, () =>
        run(process.execPath, ["--input-type=module-typescript", "--eval", script], options),
      ),
    )
    for (const { status, stderr } of ends) {
      assert.equal(status, 0, stderr)
    }
    let held = 0
    let most = 0
    for (const sign of readFileSync(log, "utf8")) {
      held += sign === "+" ? 1 : -1
      most = Math.max(most, held)
    }
    assert.equal(readFileSync(log, "utf8").length, 6 * 4 * 2)
    assert.equal(held, 0)
    assert.ok(most <= 2, `${most} at once`)
    assert.deepEqual(readdirSync(directory), [])
  })

  test("both slots are used, and each one given back goes to the next process", {
    ...patient,
  }, async () => {
    const env = environment(2, newDirectory())
    const holding = new Set<number>()
    let taken = 0
    const processes = Array.from({ length: 6 }, (_, index) =>
      hold(env, ["1"], (line) => {
        if (line === "taken") {
          taken++
          holding.add(index)
          assert.ok(holding.size <= 2, `${holding.size} at once`)
        } else {
          holding.delete(index)
        }
      }),
    )
    for (let finished = 0; finished < 6; finished++) {
      await until(() => taken === Math.min(finished + 2, 6))
      const [first] = holding
      assert.ok(first !== undefined)
      processes[first]?.child.stdin?.end()
      assert.equal(await processes[first]?.ended, 0)
    }
  })

  test("a killed owner frees its slot", { ...patient }, async () => {
    const directory = newDirectory()
    const env = environment(1, directory)
    let first = ""
    let second = ""
    const owner = hold(env, ["1"], (line) => {
      first = line
    })
    await until(() => first === "taken")
    const next = hold(env, ["1"], (line) => {
      second = line
    })
    await until(() => readdirSync(directory).length === 2)
    assert.equal(second, "")

    owner.child.kill("SIGKILL")
    await until(() => second === "taken")
    next.child.stdin?.end()
    assert.equal(await next.ended, 0)
    assert.deepEqual(readdirSync(directory), [])
  })

  test("a ticket without a sign of life does not count, even if its number is in use", async () => {
    const directory = newDirectory()
    mkdirSync(directory)
    // This process runs, but it did not add this ticket: the number was given to it later.
    const old = join(directory, `7-${process.pid}`)
    writeFileSync(old, "")
    const longAgo = new Date(Date.now() - 3_600_000)
    utimesSync(old, longAgo, longAgo)
    const giveBack = await takeSlot({ slots: 1, directory })
    assert.deepEqual(readdirSync(directory), [`8-${process.pid}`])
    giveBack()
  })

  test("a process can wait for several slots, and says once how many are ahead", {
    ...patient,
  }, async () => {
    const directory = newDirectory()
    const lines: string[] = []
    const options = { noticeMs: 0, tell: (line: string) => lines.push(line) }
    const queue = { slots: 1, directory }
    const giveBack = await takeSlot(queue, options)
    const second = takeSlot(queue, options)
    await until(() => lines.length > 0)
    // Several looks at the queue later, there is still one line.
    await sleep(500)
    assert.deepEqual(lines, [
      "Waiting for a slot to compile: 1 ahead, 1 at a time (POSTUISQL_SLOTS).",
    ])
    giveBack()
    const giveSecondBack = await second
    giveSecondBack()
    assert.deepEqual(readdirSync(directory), [])
  })

  test("without POSTUISQL_SLOTS, nothing waits and nothing is written", {
    ...patient,
  }, async () => {
    const directory = newDirectory()
    const env = environment(1, directory)
    delete env.POSTUISQL_SLOTS
    const processes = [1, 2, 3].map(() => {
      const lines: string[] = []
      return { lines, ...hold(env, ["1"], (line) => lines.push(line)) }
    })
    // All of them hold one at the same time.
    await until(() => processes.every(({ lines }) => lines[0] === "taken"))
    for (const { child, ended } of processes) {
      child.stdin.end()
      assert.equal(await ended, 0)
    }
    assert.equal(existsSync(directory), false)
  })

  test("a build waits in the queue", { ...patient }, async () => {
    const directory = newDirectory()
    const giveBack = await takeSlot({ slots: 1, directory })
    const output = join(temporary, "never-built")
    const child = spawn(process.execPath, ["scripts/build.ts", "test/programs/auth.ts", output], {
      cwd: root,
      env: environment(1, directory),
      stdio: "ignore",
    })
    started.push(child)
    await until(() => readdirSync(directory).includes(`2-${child.pid}`))
    child.kill("SIGKILL")
    giveBack()
  })
})

test("scriptc is started in one place, which takes a slot", () => {
  // Another start of it would not wait in the queue.
  const files = globSync("{scripts,src,test}/**/*.ts", { cwd: root }).filter((file) =>
    /resolve\("scriptc|scriptc\/launcher\.mjs"\)/.test(readFileSync(join(root, file), "utf8")),
  )
  assert.deepEqual(
    files.map((file) => file.replaceAll("\\", "/")).filter((file) => file !== "test/slots.test.ts"),
    ["scripts/scriptc.ts"],
  )
})
