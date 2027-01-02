// How a program runs, with Node in its place. `test/programs/config/backups.ts` finds and runs one that
// is an executable of its own, also natively.
import assert from "node:assert/strict"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { after, describe, test } from "node:test"
import { isCancelled } from "../core/index.ts"
import { findTool, runBackupTool, type ToolRun } from "./backup-tool.ts"

const folder = realpathSync(mkdtempSync(join(tmpdir(), "postuisql-")))
after(() => rmSync(folder, { recursive: true, force: true }))

const node = basename(process.execPath)
const secret = { variable: "TOOL_PASSWORD", value: "hunter2" }
const isWindows = process.platform === "win32"

/** Runs a script of Node, with a password. */
function run(script: string, options: Partial<ToolRun> = {}): Promise<string> {
  return runBackupTool({
    program: process.execPath,
    args: ["-e", script],
    variables: {},
    password: secret,
    folder,
    ...options,
  })
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe("a run", () => {
  test("gives what the program writes, and what it says without the password", async () => {
    const parts: Buffer[] = []
    const said = await run(
      "process.stdout.write('é'.repeat(9)); console.error('password hunter2\\x1b[2J', process.cwd())",
      { onOutput: (chunk) => parts.push(chunk) },
    )
    assert.equal(Buffer.concat(parts).toString("utf8"), "é".repeat(9))
    assert.equal(said, `password ***\\x1b[2J ${folder}`)
  })

  test("that fails has the sentence of the program first", async () => {
    await assert.rejects(run("console.error('no room for hunter2'); process.exitCode = 3"), {
      message: `no room for ***\n${node} failed with the code 3.`,
    })
    await assert.rejects(run("process.exitCode = 1"), {
      message: `${node} failed with the code 1.`,
    })
  })

  test("keeps the end of what a talkative program says, and no part of the password", async () => {
    const script =
      "for (let i = 0; i < 9000; i++) console.error('hunter2 ' + i); process.exitCode = 1"
    const error: unknown = await run(script).catch((reason: unknown) => reason)
    assert.ok(error instanceof Error)
    assert.ok(error.message.length < 20_000)
    assert.match(error.message, /\*\*\* 8999\n/)
    assert.doesNotMatch(error.message, /hunter2|unter|ter2/)
    // One line, whose start can be a part of the password.
    assert.equal(await run("process.stderr.write('hunter2'.repeat(9000))"), "")
  })

  test("that cannot start says so, without a variable", async () => {
    const missing = join(folder, "no-such-tool")
    await assert.rejects(run("", { program: missing }), {
      message: `${missing} could not be started.`,
    })
    const password = { variable: "TOOL_PASSWORD", value: "hunter2\0" }
    await assert.rejects(run("", { password }), {
      message: `The password has a character that ${node} cannot receive.`,
    })
    await assert.rejects(
      run("", { variables: { OTHER: "x\0hunter2" } }),
      (error: Error) => !error.message.includes("hunter2"),
    )
  })

  test("is cancelled before its start", async () => {
    await assert.rejects(run("", { signal: AbortSignal.abort() }), isCancelled)
  })

  for (const [name, script, skip] of [
    ["a program", "", false],
    // Windows ends a program at once, whatever it wants.
    ["a program that refuses to end", "process.on('SIGTERM', () => {});", isWindows],
  ] as const) {
    test(`is cancelled, and ${name} is gone`, { skip }, async () => {
      const controller = new AbortController()
      let pid = 0
      await assert.rejects(
        run(`${script} setInterval(() => {}, 1000); console.log(process.pid)`, {
          signal: controller.signal,
          onOutput: (chunk) => {
            pid = Number(chunk.toString("utf8"))
            controller.abort()
          },
        }),
        isCancelled,
      )
      assert.ok(pid > 0)
      assert.equal(isRunning(pid), false)
    })
  }

  test("ends when it is too long", async () => {
    await assert.rejects(run("setInterval(() => {}, 1000)", { limitMs: 200 }), {
      message: `${node} did not end in time.`,
    })
  })

  test("does not wait for what the program left behind", async () => {
    // It has the pipes of the program, and lasts as long as this test would hang.
    const left = "setTimeout(() => {}, 600000)"
    const script = `const { spawn } = require("node:child_process")
      const child = spawn(process.execPath, ["-e", ${JSON.stringify(left)}], { stdio: "inherit", detached: true })
      child.unref()
      console.error(child.pid)`
    const pid = Number(await run(script))
    assert.ok(isRunning(pid))
    process.kill(pid, "SIGKILL")
  })
})

test("the output is read to its end, or until the run is cancelled", async () => {
  // Another program writes the end of it, long after the first one is gone.
  const script = (last: string) => `const { spawn } = require("node:child_process")
    process.stdout.write("first ")
    spawn(process.execPath, ["-e", ${JSON.stringify(last)}], { stdio: "inherit", detached: true }).unref()`
  const parts: string[] = []
  const onOutput = (chunk: Buffer) => parts.push(chunk.toString("utf8"))
  await run(script("setTimeout(() => process.stdout.write('last'), 1500)"), { onOutput })
  assert.equal(parts.join(""), "first last")

  const controller = new AbortController()
  let pid = 0
  await assert.rejects(
    run(script("console.log(process.pid); setTimeout(() => {}, 600000)"), {
      signal: controller.signal,
      onOutput: (chunk) => {
        pid = Number(/\d+/.exec(chunk.toString("utf8"))?.[0] ?? 0)
        if (pid > 0) {
          // By then, the first one is gone, or about to be.
          setTimeout(() => controller.abort(), 200)
        }
      },
    }),
    isCancelled,
  )
  process.kill(pid, "SIGKILL")
})

test("a program that is nowhere says what to install", async () => {
  const wanted = {
    name: "postuisql-no-such-tool",
    folders: [join(folder, "*", "bin"), join(folder, "none", "*"), folder],
    readVersion: () => "1",
    isRecent: () => true,
    advice: "Install the tools of Shop 18.",
  }
  await assert.rejects(findTool(wanted, null), {
    message: "postuisql-no-such-tool was not found. Install the tools of Shop 18.",
  })
  // A name is only looked for in PATH, and a path starts from the current folder.
  await assert.rejects(findTool(wanted, "no-such-name"), {
    message: "no-such-name was not found. Install the tools of Shop 18.",
  })
  const given = join(folder, "no-such-path")
  await assert.rejects(findTool(wanted, given), {
    message: `${given} could not be started. Install the tools of Shop 18.`,
  })
})
