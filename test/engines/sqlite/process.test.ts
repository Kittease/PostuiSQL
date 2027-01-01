// The process that owns a SQLite file, seen from outside: the program goes on while it works, and it
// never outlives the program. With Node, then with the same program as a native executable.
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, renameSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { buildLimit } from "../../../scripts/limits.ts"
import { timeLimit } from "../../helpers/speed.ts"

const root = fileURLToPath(new URL("../../..", import.meta.url))
const program = join("test", "programs", "sqlite-connection.ts")
const directory = mkdtempSync(join(tmpdir(), "postuisql-"))
const executable = join(directory, "sqlite-connection.exe")

/** It only catches a hang. */
const limitMs = 180_000

before(() => {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ["scripts/build.ts", program, executable],
    { cwd: root, encoding: "utf8", timeout: buildLimit(300_000) },
  )
  assert.equal(status, 0, stdout + stderr)
  assert.doesNotMatch(stdout + stderr, /defer|warning/)
})

after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 10 }))

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Waits for a process to be gone, then checks that the file it had can be renamed and removed. */
async function checkGone({ folder, owner }: { folder: string; owner: number }): Promise<void> {
  const end = performance.now() + 60_000
  while (isRunning(owner)) {
    assert.ok(performance.now() < end, `the process ${owner} is left`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  renameSync(join(folder, "busy.db"), join(folder, "free.db"))
  rmSync(folder, { recursive: true, force: true, maxRetries: 10 })
}

for (const [name, command, args] of [
  ["Node", process.execPath, [program]],
  ["the native executable", executable, []],
] as const) {
  describe(`with ${name}`, () => {
    const run = (mode: string) => {
      const options = { cwd: root, encoding: "utf8", timeout: limitMs } as const
      const { status, stdout, stderr } = spawnSync(command, [...args, mode], options)
      assert.equal(status, 0, stderr)
      return JSON.parse(stdout)
    }

    test("the program goes on during a slow statement, and stops it at once", () => {
      // A shared machine can stop any program for a moment. What we do wrong shows every time.
      for (let triesLeft = 2; ; triesLeft--) {
        const { took, pause, rows, cancel, next, left } = run("measure")
        console.log(
          `${process.platform}, ${name}: a statement of ${took} ms, longest pause ${pause} ms; 100,000 rows, longest pause ${rows.pause} ms; stopped in ${cancel} ms, the next one in ${next} ms`,
        )
        assert.equal(left, 0)
        // A program that waits for the statement pauses as long as it: the limit of a busy machine
        // would allow that.
        const longestPause = Math.min(timeLimit(50), took / 2)
        if (triesLeft > 0 && (pause >= longestPause || cancel >= timeLimit(100))) {
          continue
        }
        assert.ok(pause < longestPause, `a pause of ${pause} ms`)
        assert.ok(cancel < timeLimit(100), `stopped after ${cancel} ms`)
        return
      }
    })

    test("no process is left when the program ends during a statement", async () => {
      await checkGone(run("exit"))
    })

    // On Windows, `kill` ends a program without telling it.
    for (const [what, mode, signal, to] of [
      ["Ctrl+C in a terminal", "wait", "SIGINT", "both"],
      ["Ctrl+C that ends the process of the file first", "late", "SIGINT", "none"],
      ["SIGINT", "wait", "SIGINT", "program"],
      ["SIGTERM", "wait", "SIGTERM", "program"],
      ["SIGHUP", "wait", "SIGHUP", "program"],
    ] as const) {
      test(`${what} ends both during a statement`, {
        skip: process.platform === "win32",
      }, async () => {
        const child = spawn(command, [...args, mode], {
          cwd: root,
          detached: true,
          stdio: ["ignore", "pipe", "pipe"],
        })
        let said = ""
        child.stderr.setEncoding("utf8").on("data", (text: string) => {
          said += text
        })
        const [line] = await once(child.stdout, "data")
        const ended = once(child, "close")
        const pid = child.pid ?? 0
        if (to !== "none") {
          process.kill(to === "both" ? -pid : pid, signal)
        }
        assert.deepEqual([await ended, said], [[null, signal], ""])
        await checkGone(JSON.parse(String(line)))
      })
    }
  })
}
