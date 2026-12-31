// `npm run guard` on fake executables, and the rules by which it compares.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { frameBudget, memoryBudget, sizeBudget } from "../scripts/bench-report.ts"
import { machineName } from "../scripts/guard.ts"
import {
  compare,
  comparisonTable,
  isDoubtful,
  isWorse,
  type Reference,
  tolerances,
} from "../scripts/guard-report.ts"
import { cannotMeasure, measurements } from "../scripts/measures.ts"
import { withoutTerminal } from "./helpers/terminal.ts"
import { awake } from "./programs/bench-session.ts"

const reference: Reference = {
  tag: "v0.1.0",
  machine: "a machine",
  date: "2026-12-31",
  values: { size: 17, typing: 2, rest: 8, memory: 100 },
}
const typing = { id: "typing", name: "A letter", budget: frameBudget }
const rest = { id: "rest", name: "Memory", budget: memoryBudget }
const worst = (id: string) => (reference.values[id] ?? 0) * (1 + Number(tolerances[id]))

describe("a measure", () => {
  test("is worse beyond its tolerance only", () => {
    assert.ok(!isWorse(compare(typing, 1, reference)))
    assert.ok(!isWorse(compare(typing, worst("typing"), reference)))
    assert.ok(isWorse(compare(typing, worst("typing") + 0.01, reference)))
  })

  test("may take longer when the reference does too at that moment, and only then", () => {
    assert.ok(!isWorse(compare(typing, worst("typing") * 2, reference, 4)))
    assert.ok(isWorse(compare(typing, worst("typing") * 2 + 0.01, reference, 4)))
    // The recorded value stays the limit when the machine is faster than on that day.
    assert.ok(!isWorse(compare(typing, worst("typing"), reference, 1)))
  })

  test("that is taken beside the reference is compared with that moment alone", () => {
    const beside = { ...typing, beside: true } as const
    assert.ok(!isWorse(compare(beside, 1.5, reference, 1)))
    assert.ok(isWorse(compare(beside, 1.51, reference, 1)))
    // Not measured yet.
    assert.ok(isDoubtful(compare(beside, Number.NaN, reference)))
  })

  test("is taken again in turns from 10 % above the reference, though its tolerance is larger", () => {
    assert.ok(!isDoubtful(compare(typing, 2.19, reference)))
    const above = compare(typing, 2.21, reference)
    assert.ok(isDoubtful(above) && !isWorse(above))
    assert.ok(isDoubtful(compare(typing, Number.NaN, reference)))
    // The size does not depend on the moment.
    const size = { id: "size", name: "Size", budget: sizeBudget }
    assert.ok(!isDoubtful(compare(size, 23, reference)))
  })

  test("of the memory after many rows is taken again in turns from 3 %", () => {
    const memory = { id: "memory", name: "Memory", budget: memoryBudget }
    assert.ok(!isDoubtful(compare(memory, 102.9, reference)))
    const above = compare(memory, 103.1, reference)
    assert.ok(isDoubtful(above) && !isWorse(above))
    // At rest, it is compared as the times are.
    assert.ok(!isDoubtful(compare(rest, 8.7, reference)))
  })

  test("of the size is only limited by its budget", () => {
    const size = { id: "size", name: "Size", budget: sizeBudget }
    assert.ok(!isWorse(compare(size, 24, reference)))
    assert.ok(isWorse(compare(size, 24.1, reference)))
    assert.ok(isWorse(compare(size, 24.1, reference, 30)))
  })

  test("that gave nothing is worse", () => {
    assert.ok(isWorse(compare(typing, Number.NaN, reference)))
  })

  test("without a reference is refused", () => {
    const start = { id: "start", name: "Start", budget: frameBudget }
    assert.throws(() => compare(start, 1, reference), /The reference has no "start"/)
  })
})

test("the table names what is worse", () => {
  const comparisons = [compare(typing, 20, reference), compare(rest, 6, reference)]
  const [, , first = "", second = ""] = comparisonTable(comparisons, "v0.1.0").split("\n")
  assert.match(first, /^\| A letter \| 2\.00 ms \| 20\.00 ms \| \+900 % \| .* \| WORSE \|$/)
  assert.match(second, /^\| Memory \| 8\.00 MB \| 6\.00 MB \| -25 % \| .* \| ok \|$/)
})

test("each measure has a tolerance, and each machine recorded has them all", () => {
  const ids = measurements.filter(({ added }) => added !== true).map(({ id }) => id)
  assert.deepEqual(Object.keys(tolerances), ids)
  const { machines }: { machines: Reference[] } = JSON.parse(
    readFileSync(new URL("guard/speed.json", import.meta.url), "utf8"),
  )
  assert.ok(machines.length > 0)
  for (const { values } of machines) {
    assert.deepEqual(Object.keys(values), ids)
  }
})

test("what waits between two letters without sleeping lets the other work go on", async () => {
  const start = performance.now()
  let fired = 0
  setTimeout(() => {
    fired = performance.now()
  }, 1)
  await awake(20)
  assert.ok(performance.now() - start >= 20)
  assert.ok(fired > 0)
})

describe("the command", { skip: cannotMeasure() ?? withoutTerminal }, () => {
  const directory = mkdtempSync(join(tmpdir(), "postuisql-"))
  after(() => rmSync(directory, { recursive: true, force: true }))

  const log = join(directory, "starts")

  /** Writes an executable that notes its name, and draws its first frame after some time. */
  function program(name: string, seconds: number): string {
    const path = join(directory, name)
    writeFileSync(
      path,
      `#!/bin/sh\necho ${name} >> '${log}'\nsleep ${seconds}\nprintf '\\033[?2026l'\nsleep 60\n`,
      {
        mode: 0o755,
      },
    )
    return path
  }

  /** Runs the guard on a program, with `old` in place of v0.1.0, whose start took 100 ms. */
  function guard(app: string, old: string, machine = machineName()) {
    return run(["--app", app, "--old-app", old, "--only", "start", "--rounds", "1"], machine)
  }

  function run(options: readonly string[], machine = machineName()) {
    const file = join(directory, "speed.json")
    const recorded = { ...reference, machine, values: { start: 100, typing: 1000, memory: 1000 } }
    writeFileSync(file, JSON.stringify({ machines: [recorded] }))
    const command = fileURLToPath(new URL("../scripts/guard.ts", import.meta.url))
    const args = [command, ...options, "--reference", file]
    return spawnSync(process.execPath, args, { encoding: "utf8" })
  }

  const quick = program("quick", 0.01)
  const slow = program("slow", 0.32)
  const old = program("old", 0.32)

  test("accepts a program, and refuses a copy whose start is slower", () => {
    const { status, stdout, stderr } = guard(quick, quick)
    assert.equal(status, 0, stdout + stderr)
    const slower = guard(slow, quick)
    assert.equal(slower.status, 1, slower.stdout + slower.stderr)
    assert.match(slower.stderr, /Worse than v0\.1\.0 for PostgreSQL users: Start to first frame\./)
  })

  test("accepts it when the machine makes the reference as slow at that moment", () => {
    rmSync(log, { force: true })
    const { status, stdout, stderr } = guard(slow, old)
    assert.equal(status, 0, stdout + stderr)
    assert.match(stdout, /Measured again in turns with v0\.1\.0: Start to first frame\./)
    // A round alone, then one start of each in turn: both meet the same moments of the machine.
    const starts = readFileSync(log, "utf8").trim().split("\n")
    assert.deepEqual(starts.slice(0, 10), Array(10).fill("slow"))
    assert.deepEqual(starts.slice(10, 14), ["old", "slow", "slow", "old"])
    assert.equal(starts.filter((name) => name === "old").length, starts.length / 2 - 5)
  })

  test("reads the rows once in each round for the memory, which one scan does not tell", () => {
    const scans = join(directory, "scans")
    const bench = join(directory, "bench")
    const lines = ["#!/bin/sh", `echo "$1" >> '${scans}'`, `echo '{"times":[1]}'`, "cat"]
    writeFileSync(bench, `${lines.join("\n")}\n`, { mode: 0o755 })
    const options = ["--app", quick, "--bench", bench, "--only", "memory", "--rounds", "3"]
    const { status, stdout, stderr } = run(options)
    assert.equal(status, 0, stdout + stderr)
    assert.equal(readFileSync(scans, "utf8"), "scan\nscan\nscan\n")
  })

  test("compares a letter with v0.1.0 at that moment, however far below its record both are", () => {
    const order = join(directory, "letters")
    const letters = (name: string, ms: number) => {
      const path = join(directory, name)
      const lines = ["#!/bin/sh", `echo ${name} >> '${order}'`, `echo '{"times":[${ms}]}'`, "cat"]
      writeFileSync(path, `${lines.join("\n")}\n`, { mode: 0o755 })
      return path
    }
    const before = letters("before", 1)
    const judge = (bench: string) => {
      const programs = ["--app", quick, "--bench", bench, "--old-app", quick, "--old-bench", before]
      return run([...programs, "--only", "typing", "--rounds", "2"])
    }
    const same = judge(letters("same", 1.4))
    assert.equal(same.status, 0, same.stdout + same.stderr)
    assert.match(
      same.stdout,
      /Only measured in turns with v0\.1\.0: A letter in 5,000 lines of SQL\./,
    )
    assert.equal(readFileSync(order, "utf8"), "before\nsame\nbefore\nsame\n")
    const slower = judge(letters("slower", 1.6))
    assert.equal(slower.status, 1, slower.stdout + slower.stderr)
    assert.match(slower.stderr, /Worse than v0\.1\.0 .*: A letter in 5,000 lines of SQL\./)
  })

  test("does not compare the times of two machines", () => {
    const { status, stderr } = guard(quick, quick, "another machine")
    assert.equal(status, 2)
    assert.match(stderr, /was not measured on this machine/)
  })
})
