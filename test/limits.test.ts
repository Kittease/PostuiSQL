// The environment variables that limit how much of a shared machine our scripts and tests use.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { buildLimit, readJobs, readQueue, testArguments } from "../scripts/limits.ts"
import { run } from "../scripts/run.ts"
import { timeLimit } from "./helpers/speed.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const temporary = mkdtempSync(join(tmpdir(), "postuisql-limits-"))

after(() => rmSync(temporary, { recursive: true, force: true }))

test("a time limit is longer on a busy machine, and where the load is not known", () => {
  const linux = { system: "linux", load: 4, processors: 4 } as const
  assert.equal(timeLimit(16, linux), 16)
  assert.equal(timeLimit(16, { ...linux, load: 4.1 }), 320)
  assert.equal(timeLimit(16, { ...linux, system: "win32", load: 0 }), 320)
})

describe("a time limit", () => {
  const idle = { load: 0, processors: 4 } as const

  for (const system of ["linux", "darwin"] as const) {
    test(`is longer on a runner of CI with ${system}, however calm it looks`, () => {
      assert.equal(timeLimit(16, { ...idle, system, ci: "true" }), 320)
    })

    test(`is short on the calm machine of a developer with ${system}`, () => {
      for (const ci of [undefined, "", "false"]) {
        assert.equal(timeLimit(16, { ...idle, system, ci }), 16)
      }
    })
  }

  test("is not made longer twice", () => {
    assert.equal(timeLimit(16, { system: "win32", load: 9, processors: 4, ci: "true" }), 320)
  })

  test("reads the variable of this machine", (t) => {
    const { CI } = process.env
    t.after(() => {
      if (CI === undefined) {
        delete process.env.CI
      } else {
        process.env.CI = CI
      }
    })
    process.env.CI = "true"
    assert.equal(timeLimit(16), 320)
  })
})

describe("the variables", () => {
  test("set nothing when they are not there or empty", () => {
    for (const env of [
      {},
      { POSTUISQL_JOBS: "", POSTUISQL_SLOTS: "", POSTUISQL_SLOTS_DIR: "/a" },
    ]) {
      assert.equal(readJobs(env), null)
      assert.equal(readQueue(env), null)
      assert.equal(buildLimit(300_000, env), 300_000)
      assert.deepEqual(testArguments(["a.test.ts"], env), ["--test", "a.test.ts"])
    }
  })

  test("a queue is in the given directory, or in one that every checkout finds", () => {
    const directory = join(temporary, "shared")
    assert.deepEqual(readQueue({ POSTUISQL_SLOTS: "4", POSTUISQL_SLOTS_DIR: directory }), {
      slots: 4,
      directory,
    })
    assert.deepEqual(readQueue({ POSTUISQL_SLOTS: "4" }), {
      slots: 4,
      directory: join(tmpdir(), "postuisql-slots"),
    })
  })

  test("the wait for a slot is not part of the time limit of a build", () => {
    assert.ok(buildLimit(300_000, { POSTUISQL_SLOTS: "4" }) > 24 * 3_600_000)
  })

  test("refuse what they cannot use", () => {
    for (const value of ["0", "-1", "2.5", "many"]) {
      assert.throws(() => readJobs({ POSTUISQL_JOBS: value }), /POSTUISQL_JOBS is .* whole number/)
      assert.throws(() => readQueue({ POSTUISQL_SLOTS: value }), /POSTUISQL_SLOTS is/)
    }
    assert.throws(
      () => readQueue({ POSTUISQL_SLOTS: "1", POSTUISQL_SLOTS_DIR: "slots" }),
      /POSTUISQL_SLOTS_DIR is "slots"\. Give an absolute path\./,
    )
  })
})

describe("the npm scripts that run tests", () => {
  const { scripts }: { scripts: Record<string, string> } = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  )
  const concerned = Object.entries(scripts).filter(([, command]) =>
    /node --test|scripts\/test\.ts/.test(command),
  )

  test("are the unit tests, the integration tests and the scenarios", () => {
    assert.deepEqual(
      concerned.map(([name]) => name),
      ["test", "test:int", "test:e2e"],
    )
  })

  /** Prints, at the end of a process, the arguments of the programs that it started. */
  const recorder = `import { subscribe } from "node:diagnostics_channel"
const started = []
subscribe("child_process", ({ process: child }) => started.push(child))
process.on("exit", () => console.error(JSON.stringify(started.map((child) => child.spawnargs))))`

  /** Runs the part of a script that starts the tests, where there are none, and returns how. */
  function startedWith(command: string, jobs: string | undefined): unknown {
    const [, quoted = ""] = /(?:^|&& )node scripts\/test\.ts ((?:"[^"]+" ?)+)$/.exec(command) ?? []
    const patterns = quoted.split('"').filter((text) => text.trim() !== "")
    assert.ok(patterns.length > 0, command)
    const { stderr } = spawnSync(
      process.execPath,
      [
        ...["--import", `data:text/javascript,${encodeURIComponent(recorder)}`],
        ...[join(root, "scripts/test.ts"), ...patterns],
      ],
      { cwd: temporary, encoding: "utf8", env: { ...process.env, POSTUISQL_JOBS: jobs } },
    )
    const calls = JSON.parse(stderr.split("\n").find((line) => line.startsWith("[[")) ?? "[]")
    assert.equal(calls.length, 1, stderr)
    const [node, ...args] = calls[0]
    assert.equal(node, process.execPath)
    assert.deepEqual(args.slice(-patterns.length), patterns)
    return args.slice(0, -patterns.length)
  }

  for (const [name, command] of concerned) {
    test(`npm run ${name} passes POSTUISQL_JOBS to Node`, () => {
      assert.deepEqual(startedWith(command, "2"), ["--test", "--test-concurrency=2"])
      assert.deepEqual(startedWith(command, undefined), ["--test"])
    })
  }
})

test("a signal reaches the program, whose end is waited for", {
  skip: process.platform === "win32" && "Windows has no signals",
}, async () => {
  const listeners = process.listenerCount("SIGTERM")
  const ending = run(process.execPath, ["--eval", "setInterval(() => {}, 1000)"], {
    stdio: "pipe",
    forwardSignals: true,
  })
  process.kill(process.pid, "SIGTERM")
  assert.equal((await ending).signal, "SIGTERM")
  assert.equal(process.listenerCount("SIGTERM"), listeners)
})
