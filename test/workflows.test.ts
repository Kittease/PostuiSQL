// When the workflows of GitHub Actions run, and which run cancels or waits for which.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { matchesGlob } from "node:path"
import { describe, test } from "node:test"
import { runInNewContext } from "node:vm"

function read(name: string): string {
  return readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8")
}

/** The part of the `github` context that the workflows read. */
type Run = { event_name: string; ref: string; run_id: string; workflow: string }

/** Replaces the expressions of a value. Those used here mean the same in JavaScript. */
function evaluate(value: string, github: Run): string {
  return value.replace(/\$\{\{ (.*?) \}\}/g, (_match, expression: string) =>
    String(
      runInNewContext(expression, {
        github,
        startsWith: (text: string, start: string) => text.startsWith(start),
      }),
    ),
  )
}

/** The concurrency rules of a workflow for one run. */
function concurrencyOf(text: string, github: Run): { group: string; cancels: boolean } {
  const [, group, cancel] =
    /^concurrency:\n {2}group: (.*)\n {2}cancel-in-progress: (.*)\n\n/m.exec(text) ?? []
  assert.ok(group !== undefined && cancel !== undefined, "no concurrency block")
  const cancels = evaluate(cancel, github)
  assert.match(cancels, /^(true|false)$/)
  return { group: evaluate(group, github), cancels: cancels === "true" }
}

function run(event_name: string, ref: string, run_id: string, workflow = "CI"): Run {
  return { event_name, ref, run_id, workflow }
}

/** The text of the `on` block. */
function triggersOf(text: string): string {
  return /^on:\n((?: {2}.*\n)+)/m.exec(text)?.[1] ?? ""
}

for (const name of ["ci.yml", "binaries.yml"]) {
  describe(`the concurrency of ${name}`, () => {
    const text = read(name)
    const rules = (github: Run) => concurrencyOf(text, github)
    const main = rules(run("push", "refs/heads/main", "1"))

    test("on main, lets a run finish and keeps one waiting", () => {
      // GitHub keeps one waiting run in a group, the newest, unless `queue` says otherwise.
      assert.deepEqual(rules(run("push", "refs/heads/main", "2")), main)
      assert.equal(main.cancels, false)
      assert.doesNotMatch(text, /^ *queue:/m)
    })

    for (const [place, event, ref, other] of [
      ["another branch", "push", "refs/heads/a", "refs/heads/b"],
      ["a pull request", "pull_request", "refs/pull/1/merge", "refs/pull/2/merge"],
    ] as const) {
      test(`on ${place}, cancels the run that a new push supersedes, and no other`, () => {
        const first = rules(run(event, ref, "1"))
        assert.deepEqual(rules(run(event, ref, "2")), first)
        assert.equal(first.cancels, true)
        assert.notEqual(rules(run(event, other, "3")).group, first.group)
        assert.notEqual(first.group, main.group)
      })
    }

    test("in a release, shares its group with no other run", () => {
      const release = rules(run("push", "refs/tags/v1.2.3", "1", "Release"))
      const again = rules(run("push", "refs/tags/v1.2.3", "2", "Release"))
      assert.notEqual(release.group, main.group)
      assert.notEqual(release.group, again.group)
    })
  })
}

test("the workflows that a release calls do not wait for each other", () => {
  const release = run("push", "refs/tags/v1.2.3", "1", "Release")
  const groups = ["ci.yml", "binaries.yml"].map((name) => concurrencyOf(read(name), release).group)
  assert.equal(new Set(groups).size, 2)
})

describe("the triggers", () => {
  const branch = read("binaries-branch.yml")

  test("CI runs on every branch and pull request", () => {
    assert.match(
      triggersOf(read("ci.yml")),
      /^ {2}push:\n {4}branches: \["\*\*"\]\n {2}pull_request:\n/,
    )
  })

  test("Binaries runs on every push to main, and by hand", () => {
    const triggers = triggersOf(read("binaries.yml"))
    assert.match(triggers, /^ {2}push:\n {4}branches: \[main\]\n {2}workflow_dispatch:\n/m)
    assert.doesNotMatch(triggers, /paths/)
  })

  test("Binaries runs on another branch only when a file that affects packaging changed", () => {
    const triggers = triggersOf(branch)
    assert.match(triggers, /^ {2}push:\n {4}branches-ignore: \[main\]\n {4}paths:\n( {6}- .*\n)+$/)
    const paths = [...triggers.matchAll(/^ {6}- (.*)$/gm)].map(([, path]) => path ?? "")
    const starts = (file: string) => paths.some((path) => matchesGlob(file, path))
    for (const file of [
      "scripts/package.ts",
      "npm/postuisql.ts",
      "package.json",
      "package-lock.json",
      "tsconfig.json",
      "tsconfig.npm.json",
      "install.sh",
      "install.ps1",
      ".github/workflows/binaries.yml",
    ]) {
      assert.ok(starts(file), file)
    }
    for (const file of ["src/main.ts", "test/archive.test.ts", "docs/spec.md", "README.md"]) {
      assert.ok(!starts(file), file)
    }
  })

  test("the workflow of the branches does nothing but call Binaries, in a group of its own", () => {
    const [, jobs] = branch.split("\njobs:\n")
    assert.equal(
      jobs,
      "  binaries:\n    name: Binaries\n    uses: ./.github/workflows/binaries.yml\n",
    )
    const push = run("push", "refs/heads/a", "1", "Binaries (branch)")
    const caller = concurrencyOf(branch, push)
    assert.equal(caller.cancels, true)
    assert.notEqual(caller.group, concurrencyOf(read("binaries.yml"), push).group)
  })
})
