import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { targets } from "../scripts/archive.ts"
import { packageName } from "../scripts/npm-packages.ts"
import { type Commit, parseTag, releaseNotes } from "../scripts/release-notes.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const directory = mkdtempSync(join(tmpdir(), "postuisql-release-"))
after(() => rmSync(directory, { recursive: true, force: true }))

describe("a release tag", () => {
  test("gives the version, and tells a pre-release from its suffix", () => {
    assert.deepEqual(parseTag("v1.20.3"), { tag: "v1.20.3", version: "1.20.3", prerelease: false })
    assert.deepEqual(parseTag("v0.0.1-rc.1"), {
      tag: "v0.0.1-rc.1",
      version: "0.0.1-rc.1",
      prerelease: true,
    })
  })

  for (const tag of ["vnext", "v1", "v1.2", "1.2.3", "v01.2.3", "v1.2.3-", "v1.2.3-rc.01"]) {
    test(`${tag} is refused`, () => {
      assert.throws(() => parseTag(tag), /is not a release tag\. Name it like v1\.2\.3/)
    })
  }
})

describe("release notes", () => {
  function notes(...subjects: string[]): string {
    const commits = subjects.map((subject, index): Commit => ({ hash: `abc${index}`, subject }))
    return releaseNotes(commits, "https://example.test/log")
  }

  test("group the commits by type, the most useful types first", () => {
    assert.equal(
      notes(
        "👷 ci(TSQL-1): build every target",
        "🐛 fix(TSQL-2): keep comments",
        "✨ feat(TSQL-3): add themes",
        "♻️ refactor(TSQL-3): share the colours",
        "✨ feat(TSQL-4): add reports",
        "feat!: rename the settings",
        "Revert a change",
      ),
      `## Breaking changes

- rename the settings (abc5)

## Features

- add themes (abc2)
- add reports (abc4)

## Bug fixes

- keep comments (abc1)

## Refactoring

- share the colours (abc3)

## Continuous integration

- build every target (abc0)

## Other changes

- Revert a change (abc6)

Full list of commits: https://example.test/log
`,
    )
  })

  test("have a section for every type that CLAUDE.md allows", () => {
    const guide = readFileSync(join(root, "CLAUDE.md"), "utf8")
    const [, list = ""] = /Conventional types: (.*?)\./.exec(guide) ?? []
    const types = [...list.matchAll(/`(\w+)`/g)].map(([, type]) => type)
    assert.ok(types.length > 0)
    for (const type of types) {
      assert.doesNotMatch(notes(`✨ ${type}(TSQL-1): do it`), /Other changes/, type)
    }
  })

  test("show the characters of Markdown as they are written", () => {
    assert.match(notes("fix: read <a> and *b_c*"), /- read \\<a> and \\\*b\\_c\\\* \(abc0\)/)
  })

  test("are cut at the end of a line when GitHub would refuse them", () => {
    const text = notes(...Array.from({ length: 2000 }, () => `feat: ${"a".repeat(90)}`))
    assert.ok(text.length <= 125_000)
    assert.match(
      text,
      /\(abc\d+\)\n\nThe list is too long to be shown in full\.\n\nFull list of commits: \S+\n$/,
    )
  })
})

describe("the release script", () => {
  const config = join(directory, "gitconfig")
  writeFileSync(config, "[user]\n\tname = Test\n\temail = test@example.test\n")
  // Keeps the settings of the machine out, such as signed commits and hooks.
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: config,
    GIT_CONFIG_NOSYSTEM: "1",
    GITHUB_SERVER_URL: "https://github.com",
    GITHUB_REPOSITORY: "a/b",
  }

  function git(cwd: string, ...args: string[]): void {
    execFileSync("git", args, { cwd, env, stdio: "pipe" })
  }

  /** Creates a repository. Each item is a commit, or a tag when it starts with `v`. */
  function repository(...history: string[]): string {
    const work = mkdtempSync(join(directory, "repository-"))
    git(work, "init", "--quiet")
    for (const item of history) {
      if (/^v\d/.test(item)) {
        git(work, "tag", item)
      } else {
        git(work, "commit", "--quiet", "--allow-empty", "-m", item)
      }
    }
    return work
  }

  function release(cwd: string, ...args: string[]) {
    const output = join(cwd, "output")
    writeFileSync(output, "")
    const { status, stderr } = spawnSync(
      process.execPath,
      [join(root, "scripts/release.ts"), ...args],
      { cwd, env: { ...env, GITHUB_OUTPUT: output }, encoding: "utf8" },
    )
    const notes = () => readFileSync(join(cwd, "dist", "release-notes.md"), "utf8")
    return { status, stderr, output: readFileSync(output, "utf8"), notes }
  }

  const history = [
    "feat: one",
    "v0.1.0",
    "feat: two",
    "v0.2.0-rc.1",
    "fix: three",
    "v0.2.0-rc.2",
    "docs: four",
    "v0.2.0",
    "feat: five",
  ]

  test("starts the notes of a pre-release from the tag before it", () => {
    const { status, stderr, output, notes } = release(repository(...history), "v0.2.0-rc.2")
    assert.equal(status, 0, stderr)
    assert.equal(output, "version=0.2.0-rc.2\nprerelease=true\n")
    assert.match(
      notes(),
      /^## Bug fixes\n\n- three \([0-9a-f]+\)\n\n.*\/a\/b\/compare\/v0\.2\.0-rc\.1\.\.\.v0\.2\.0-rc\.2\n$/,
    )
  })

  test("starts the notes of a final release from the last final one", () => {
    const { status, stderr, output, notes } = release(repository(...history), "v0.2.0")
    assert.equal(status, 0, stderr)
    assert.equal(output, "version=0.2.0\nprerelease=false\n")
    assert.match(notes(), /- two .*- three .*- four .*\/compare\/v0\.1\.0\.\.\.v0\.2\.0\n$/s)
    assert.doesNotMatch(notes(), /- (one|five) /)
  })

  test("puts every commit in the notes of the first release", () => {
    const first = release(repository("feat: one", "fix: two", "v0.0.1-rc.1"), "v0.0.1-rc.1")
    assert.equal(first.status, 0, first.stderr)
    assert.match(first.notes(), /- one .*- two .*\/a\/b\/commits\/v0\.0\.1-rc\.1\n$/s)
    const only = release(repository("feat: one", "v0.0.1"), "v0.0.1")
    assert.equal(only.status, 0, only.stderr)
    assert.match(only.notes(), /- one /)
  })

  test("refuses a wrong tag, a missing one and an incomplete history", () => {
    const work = repository("feat: one", "feat: two", "v0.1.0")
    const refused = (cwd: string, args: string[], message: RegExp) => {
      const { status, stderr, output } = release(cwd, ...args)
      assert.equal(status, 1)
      assert.match(stderr, message)
      assert.equal(output, "")
    }
    refused(work, [], /Give the tag of the release/)
    refused(work, ["vnext"], /vnext is not a release tag/)
    refused(work, ["v0.2.0"], /git log .* failed/)

    const shallow = join(work, "shallow")
    const url = new URL(`file://${work.replaceAll("\\", "/").replace(/^(?!\/)/, "/")}`).href
    git(work, "clone", "--quiet", "--depth", "1", "--branch", "v0.1.0", url, shallow)
    refused(shallow, ["v0.1.0"], /The history is incomplete/)
  })
})

describe("the release workflow", () => {
  function read(name: string): string {
    return readFileSync(join(root, ".github/workflows", name), "utf8")
  }

  const workflow = read("release.yml")

  /** The text of each job, by id. */
  const jobs = new Map(
    (workflow.split("\njobs:\n")[1] ?? "")
      .split(/^(?= {2}[\w-]+:$)/m)
      .filter((text) => /^ {2}[\w-]+:$/m.test(text))
      .map((text) => [/^ {2}([\w-]+):$/m.exec(text)?.[1] ?? "", text]),
  )
  const publish = jobs.get("publish") ?? ""
  const npm = jobs.get("npm") ?? ""

  /** The jobs that a job waits for. */
  function needsOf(job: string): string[] {
    const [, needs = ""] = /^ {4}needs: \[(.*)\]$/m.exec(job) ?? []
    return needs.split(", ").sort()
  }

  test("starts on version tags only", () => {
    assert.match(workflow, /^on:\n {2}push:\n {4}tags: \["v\*"\]\n\n/m)
  })

  test("publishes only when every other job succeeded, on npm last", () => {
    const others = [...jobs.keys()].filter((id) => id !== "npm")
    assert.deepEqual(needsOf(npm), others.sort())
    assert.deepEqual(needsOf(publish), others.filter((id) => id !== "publish").sort())
    // A condition such as always() would run a job whose needs failed.
    assert.doesNotMatch(workflow, /^ {4}if:|continue-on-error:/m)
    assert.doesNotMatch(workflow.replace(npm, ""), /^\s+(- )?if:/m)
  })

  test("runs all the other workflows, which accept to be called", () => {
    // binaries-branch.yml has no job but a call of binaries.yml: see test/workflows.test.ts.
    const others = readdirSync(join(root, ".github/workflows")).filter(
      (name) => name !== "release.yml" && name !== "binaries-branch.yml",
    )
    const called = [...workflow.matchAll(/^ {4}uses: \.\/\.github\/workflows\/(.*)$/gm)]
    assert.deepEqual(called.map(([, name]) => name).sort(), others.sort())
    for (const name of others) {
      assert.match(read(name), /^ {2}workflow_call:$/m, name)
    }
  })

  test("builds the binaries with the version of the tag", () => {
    assert.match(
      jobs.get("binaries") ?? "",
      /with:\n {6}version: \$\{\{ needs\.prepare\.outputs\.version \}\}/,
    )
    const binaries = read("binaries.yml")
    const set = binaries.indexOf('npm version "$VERSION"')
    assert.ok(set > 0 && set < binaries.indexOf("npm run package"))
  })

  test("refuses generated documentation that is out of date, before the long jobs", () => {
    const prepare = jobs.get("prepare") ?? ""
    const check = prepare.indexOf("      - run: npm run docs -- --check\n")
    assert.ok(check > prepare.indexOf("      - run: npm ci\n"))
    for (const id of ["ci", "binaries"]) {
      assert.match(jobs.get(id) ?? "", /^ {4}needs: prepare$/m)
    }
  })

  test("reads the whole history for the notes", () => {
    assert.match(jobs.get("prepare") ?? "", /fetch-depth: 0/)
  })

  test("uses no secret but the npm token, in one job, and pins every action to a commit", () => {
    assert.doesNotMatch(workflow.replace(npm, ""), /\bsecrets\b/)
    const secrets = [...npm.matchAll(/\bsecrets\b.*/g)].map(([secret]) => secret)
    assert.deepEqual(secrets, ["secrets.NPM_TOKEN }}", "secrets.NPM_TOKEN }}"])
    const actions = [...workflow.matchAll(/^ {6}(?:- | {2})uses: (.*)$/gm)].map(
      ([, action]) => action ?? "",
    )
    assert.ok(actions.length > 0)
    for (const action of actions) {
      assert.match(action, /^[\w-]+\/[\w-]+@[0-9a-f]{40} # v\d/)
    }
  })

  test("can write to the repository only in the job that publishes, which runs no code of it", () => {
    assert.match(workflow, /^permissions:\n {2}contents: read\n\n/m)
    assert.deepEqual(workflow.match(/: write$/gm), [": write"])
    assert.match(publish, /permissions:\n {6}contents: write\n/)
    assert.doesNotMatch(publish + npm, /actions\/checkout/)
  })

  describe("on npm", () => {
    // Bash is not always there on Windows, and this job runs on Linux.
    const skip = process.platform === "win32"
    const steps = npm.split(/^ {6}- /m).slice(1)

    /** Runs the script of a step as GitHub does, with a stand-in for npm that notes its arguments. */
    function runStep(name: string, env: Record<string, string>, published = "") {
      const work = mkdtempSync(join(directory, "step-"))
      const step = steps.find((each) => each.startsWith(`name: ${name}\n`)) ?? ""
      const [, script = ""] = /^ {8}run: \|\n((?: {10}.*\n)+)/m.exec(step) ?? []
      writeFileSync(join(work, "script.sh"), script.replace(/^ {10}/gm, ""))
      writeFileSync(
        join(work, "npm"),
        `#!/bin/sh
if [ "$1" = view ]; then [ "$2" != "${published}" ] || echo 1.2.3; else echo "$@" >> "$CALLS"; fi
`,
        { mode: 0o755 },
      )
      for (const target of targets) {
        const packages = join(work, "packages", `npm-${target.name}`)
        mkdirSync(packages, { recursive: true })
        writeFileSync(join(packages, `postuisql-${env.VERSION}.tgz`), "")
        writeFileSync(join(packages, `${packageName(target)}-${env.VERSION}.tgz`), "")
      }
      const paths = { GITHUB_OUTPUT: join(work, "output"), CALLS: join(work, "calls") }
      for (const path of Object.values(paths)) {
        writeFileSync(path, "")
      }
      const { status, stdout, stderr } = spawnSync(
        "bash",
        ["--noprofile", "--norc", "-e", "-o", "pipefail", "script.sh"],
        {
          cwd: work,
          env: { ...process.env, ...paths, ...env, PATH: `${work}:${process.env.PATH}` },
          encoding: "utf8",
        },
      )
      assert.equal(status, 0, stderr)
      const calls = readFileSync(paths.CALLS, "utf8").split("\n").slice(0, -1)
      return { stdout, calls, output: readFileSync(paths.GITHUB_OUTPUT, "utf8") }
    }

    test("does nothing and says so without the token", { skip }, () => {
      const without = runStep("Look for the npm token", { NPM_TOKEN: "" })
      assert.equal(without.output, "found=false\n")
      assert.match(without.stdout, /^::notice .*Add an NPM_TOKEN secret/)
      const found = runStep("Look for the npm token", { NPM_TOKEN: "secret" })
      assert.deepEqual(found, { output: "found=true\n", stdout: "", calls: [] })

      const [look, ...others] = steps
      assert.match(look ?? "", /^name: Look for the npm token\n {8}id: token\n/)
      assert.ok(others.length > 0)
      for (const step of others) {
        assert.match(step, /^( {8})?if: steps\.token\.outputs\.found == 'true'$/m)
      }
    })

    const publishStep = "Publish the packages"
    const files = targets.map((target) => `npm-${target.name}/${packageName(target)}`).sort()

    test("publishes the package of each system, then postuisql", { skip }, () => {
      const { calls } = runStep(publishStep, { VERSION: "1.2.3", PRERELEASE: "false" })
      assert.deepEqual(
        calls,
        [...files, "npm-linux-x64/postuisql"].map(
          (file) => `publish ./packages/${file}-1.2.3.tgz --access public --tag latest`,
        ),
      )
    })

    test("does not make a pre-release the version that npm installs", { skip }, () => {
      const { calls } = runStep(publishStep, { VERSION: "1.2.3-rc.1", PRERELEASE: "true" })
      assert.equal(calls.length, targets.length + 1)
      for (const call of calls) {
        assert.match(call, /-1\.2\.3-rc\.1\.tgz --access public --tag next$/)
      }
    })

    test("skips what an earlier run has published", { skip }, () => {
      const env = { VERSION: "1.2.3", PRERELEASE: "false" }
      const { calls, stdout } = runStep(publishStep, env, "postuisql-linux-x64@1.2.3")
      assert.equal(stdout, "postuisql-linux-x64@1.2.3 is already published.\n")
      assert.equal(calls.length, targets.length)
      assert.doesNotMatch(calls.join("\n"), /postuisql-linux-x64-/)
    })
  })
})
