// How the tests that run the app as a native executable get it, with builds that take no time.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { isRunning } from "../scripts/slots.ts"
import { buildOnce, runBuild } from "./helpers/native-app.ts"
import { endProcess } from "./helpers/processes.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const temporary = mkdtempSync(join(tmpdir(), "postuisql-native-app-"))

after(() => rmSync(temporary, { recursive: true, force: true, maxRetries: 10 }))

describe("a build", () => {
  test("that never ends fails, and says so", async (t) => {
    // As scriptc below scripts/build.ts: a second program, which keeps what the first one prints to.
    const endless = "setInterval(() => {}, 1000)"
    const program = `const { spawn } = require("node:child_process")
      const { pid } = spawn(process.execPath, ["--eval", "${endless}"], { stdio: "inherit" })
      require("node:fs").writeFileSync(process.argv[1], JSON.stringify([process.pid, pid]))
      ${endless}`
    const file = join(temporary, "pids")
    const started = (): number[] => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [])
    t.after(() => {
      for (const pid of started()) {
        endProcess(pid)
      }
    })
    await assert.rejects(
      runBuild(["--eval", program, file], 5_000),
      /^Error: The build did not end in 5 seconds, so it was given up: it seems to hang\.\n/,
    )
    const [first, second] = started()
    assert.ok(first !== undefined && second !== undefined, "the programs did not start in time")
    assert.ok(!isRunning(first), "the build still runs")
    // Windows ends what a program of Node started with it, a moment later. Elsewhere it goes on.
    const end = performance.now() + 60_000
    while (process.platform === "win32" && isRunning(second)) {
      assert.ok(performance.now() < end, "what the build started still runs")
      await new Promise((done) => setTimeout(done, 10))
    }
  })

  test("that fails gives what it printed", async () => {
    const program = 'console.log("one"); console.error("two"); process.exit(3)'
    await assert.rejects(
      runBuild(["--eval", program], 60_000),
      /^Error: The build failed\.\none\ntwo\n$/,
    )
  })
})

describe("those who need the app at the same time", () => {
  /** Asks three times at once, and returns the answers and how many builds there were. */
  async function askTogether(name: string, build: (output: string) => Promise<void>) {
    const directory = join(temporary, name)
    let builds = 0
    const ask = () =>
      buildOnce(directory, async (output) => {
        builds++
        await new Promise((done) => setTimeout(done, 50))
        await build(output)
      })
    const answers = await Promise.allSettled([ask(), ask(), ask()])
    return { directory, answers, builds }
  }

  test("share one build", async () => {
    const { directory, answers, builds } = await askTogether("shared", async (output) =>
      writeFileSync(output, "the app"),
    )
    const value = join(directory, "postuisql.exe")
    assert.deepEqual(answers, Array(3).fill({ status: "fulfilled", value }))
    assert.equal(builds, 1)
    assert.equal(readFileSync(value, "utf8"), "the app")
  })

  test("all fail when it fails, without another build", async () => {
    const { answers, builds } = await askTogether("failed", async (output) => {
      writeFileSync(output, "half of the app")
      throw new Error("The build failed.")
    })
    assert.deepEqual(
      answers.map((answer) => answer.status === "rejected" && answer.reason.message),
      Array(3).fill("The build failed."),
    )
    assert.equal(builds, 1)
  })
})

test("the files of a run share a directory, which is removed at the end", () => {
  const files = ["one", "two"].map((name) => join(temporary, `${name}.test.mjs`))
  for (const file of files) {
    writeFileSync(
      file,
      `import { existsSync, writeFileSync } from "node:fs"
      const directory = process.env.POSTUISQL_TEST_RUN_DIR
      writeFileSync(${JSON.stringify(`${file}.txt`)}, existsSync(directory) ? directory : "none")`,
    )
  }
  const script = join(root, "scripts", "test.ts")
  // Node runs no test files below a run of test files.
  const { NODE_TEST_CONTEXT: _, ...env } = process.env
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, "*.test.mjs"], {
    cwd: temporary,
    encoding: "utf8",
    env,
  })
  assert.equal(status, 0, stdout + stderr)
  const [one = "", two] = files.map((file) => readFileSync(`${file}.txt`, "utf8"))
  assert.match(one, /postuisql-run-/)
  assert.equal(one, two)
  assert.ok(!existsSync(one), one)
})
