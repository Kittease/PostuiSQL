// `npm run guard` on fake executables, and the rules by which it compares.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { frameBudget, memoryBudget } from "../scripts/bench-report.ts"
import { machineName } from "../scripts/guard.ts"
import {
  compare,
  comparisonTable,
  isWorse,
  type Reference,
  scaleOf,
  tolerances,
} from "../scripts/guard-report.ts"
import { cannotMeasure, measurements } from "../scripts/measures.ts"
import { withoutTerminal } from "./helpers/terminal.ts"

const reference: Reference = {
  tag: "v0.1.0",
  machine: "a machine",
  date: "2026-12-31",
  yardstick: 10,
  values: { typing: 2, rest: 8 },
}
const typing = { id: "typing", name: "A letter", budget: frameBudget }
const rest = { id: "rest", name: "Memory", budget: memoryBudget }
const worst = (id: string) => (reference.values[id] ?? 0) * (1 + (tolerances[id] ?? 0))

describe("a measure", () => {
  test("is worse beyond its tolerance only", () => {
    assert.ok(!isWorse(compare(typing, 1, reference, 1)))
    assert.ok(!isWorse(compare(typing, worst("typing"), reference, 1)))
    assert.ok(isWorse(compare(typing, worst("typing") + 0.01, reference, 1)))
  })

  test("may take longer on a busy machine, but not more memory", () => {
    assert.ok(!isWorse(compare(typing, worst("typing") * 2, reference, 2)))
    assert.ok(isWorse(compare(rest, worst("rest") * 2, reference, 2)))
  })

  test("that gave nothing is worse", () => {
    assert.ok(isWorse(compare(typing, Number.NaN, reference, 1)))
  })

  test("without a reference is refused", () => {
    const start = { id: "start", name: "Start", budget: frameBudget }
    assert.throws(() => compare(start, 1, reference, 1), /The reference has no "start"/)
  })
})

test("a machine faster than the day of the reference does not make the limits stricter", () => {
  assert.equal(scaleOf(30, reference), 3)
  assert.equal(scaleOf(5, reference), 1)
})

test("the table names what is worse", () => {
  const comparisons = [compare(typing, 20, reference, 1), compare(rest, 6, reference, 1)]
  const [, , first = "", second = ""] = comparisonTable(comparisons, "v0.1.0").split("\n")
  assert.match(first, /^\| A letter \| 2\.00 ms \| 20\.00 ms \| \+900 % \| .* \| WORSE \|$/)
  assert.match(second, /^\| Memory \| 8\.00 MB \| 6\.00 MB \| -25 % \| .* \| ok \|$/)
})

test("each measure has a tolerance, and each machine recorded has them all", () => {
  const ids = measurements.map(({ id }) => id)
  assert.deepEqual(Object.keys(tolerances), ids)
  const { machines }: { machines: Reference[] } = JSON.parse(
    readFileSync(new URL("guard/speed.json", import.meta.url), "utf8"),
  )
  assert.ok(machines.length > 0)
  for (const { values } of machines) {
    assert.deepEqual(Object.keys(values), ids)
  }
})

describe("the command", { skip: cannotMeasure() ?? withoutTerminal }, () => {
  const directory = mkdtempSync(join(tmpdir(), "postuisql-"))
  after(() => rmSync(directory, { recursive: true, force: true }))

  /** Writes an executable that draws its first frame after some time. */
  function program(name: string, seconds: number): string {
    const path = join(directory, name)
    writeFileSync(path, `#!/bin/sh\nsleep ${seconds}\nprintf '\\033[?2026l'\nsleep 60\n`, {
      mode: 0o755,
    })
    return path
  }

  function guard(app: string, machine: string) {
    const file = join(directory, "speed.json")
    // No machine is slower than this yardstick, so the limit is that of the tolerance.
    const recorded = { ...reference, machine, yardstick: 1e9, values: { start: 100 } }
    writeFileSync(file, JSON.stringify({ machines: [recorded] }))
    const command = fileURLToPath(new URL("../scripts/guard.ts", import.meta.url))
    const options = ["--app", app, "--only", "start", "--rounds", "1", "--reference", file]
    return spawnSync(process.execPath, [command, ...options], { encoding: "utf8" })
  }

  test("accepts a program, and refuses a copy whose start is slower", () => {
    const { status, stdout, stderr } = guard(program("quick", 0.01), machineName())
    assert.equal(status, 0, stdout + stderr)
    const slower = guard(program("slow", 0.01 + 0.1 * (1 + (tolerances.start ?? 0))), machineName())
    assert.equal(slower.status, 1, slower.stdout + slower.stderr)
    assert.match(slower.stderr, /Worse than v0\.1\.0 for PostgreSQL users: Start to first frame\./)
  })

  test("does not compare the times of two machines", () => {
    const { status, stderr } = guard(program("other", 0.01), "another machine")
    assert.equal(status, 2)
    assert.match(stderr, /was not measured on this machine/)
  })
})
