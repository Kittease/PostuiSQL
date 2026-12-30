// When the workflows of GitHub Actions run, and which run cancels or waits for which.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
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
