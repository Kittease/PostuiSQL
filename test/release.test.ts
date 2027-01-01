import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { text } from "node:stream/consumers"
import { after, before, describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { targets } from "../scripts/archive.ts"
import { createMainPackage, createTargetPackage } from "../scripts/npm-packages.ts"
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
    return notesOf(...subjects.map((subject): [string, string[]] => [subject, ["src/main.ts"]]))
  }

  /** The notes of commits given with the files they change. */
  function notesOf(...changes: [subject: string, files: string[]][]): string {
    const commits = changes.map(
      ([subject, files], index): Commit => ({ hash: `abc${index}`, subject, files }),
    )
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

  test("announce only what changes the program as a feature or a fix", () => {
    assert.equal(
      notesOf(
        ["feat: add a clip", ["media/readme/clips.ts", "biome.json"]],
        ["fix: wait in a test", ["src/ui/help.test.ts", "test/pty.ts", "docs/spec.md"]],
        ["feat: hold the logo", ["media/reveal/film.ts"]],
        ["docs: describe the video", ["media/reveal/README.md", "media/readme/README.md"]],
        ["fix: scroll the help", ["src/ui/help.ts", "src/ui/help.test.ts", "media/a.gif"]],
        ["perf: start the npm package faster", ["npm/postuisql.ts"]],
        ["docs: describe the keys", ["README.md"]],
        ["feat!: drop a script", ["scripts/old.ts"]],
        ["feat: guard the speed", ["package.json", "scripts/guard.ts"]],
        ["fix: update tui", ["package.json", "package-lock.json"]],
      ),
      `## Breaking changes

- drop a script (abc7)

## Bug fixes

- scroll the help (abc4)
- update tui (abc9)

## Performance

- start the npm package faster (abc5)

## Documentation

- describe the keys (abc6)

## Maintenance

- add a clip (abc0)
- wait in a test (abc1)
- guard the speed (abc8)

Full list of commits: https://example.test/log
`,
    )
  })

  test("list the preparation of other engines as maintenance, unless it breaks something", () => {
    assert.equal(
      notes(
        "✨ feat(TSQL-168): add a registry",
        "♻️ refactor(TSQL-167): name the errors",
        "📝 docs(TSQL-166): describe the guard",
        "✅ test(TSQL-148): try a login",
        "✨ feat(TSQL-168)!: drop a setting",
        "✨ feat(TSQL-16): add a key",
      ),
      `## Breaking changes

- drop a setting (abc4)

## Features

- add a key (abc5)

## Maintenance

- add a registry (abc0)
- name the errors (abc1)
- describe the guard (abc2)
- try a login (abc3)

Full list of commits: https://example.test/log
`,
    )
  })

  test("tell the users of Windows that their files are saved", () => {
    assert.match(
      notes("🐛 fix(TSQL-165): read paths with accents right in the Windows executable"),
      /^## Bug fixes\n\n- on Windows, save your profiles and queries .* C:\\\\Users\\\\José: .* \(abc0\)\n/,
    )
  })

  test("tell the free layout as a whole, without the steps that no release had", () => {
    const text = notes(
      "✨ feat(TSQL-203): put SQL and Results side by side",
      "✨ feat(TSQL-208): read and write a layout as a line",
      "✨ feat(TSQL-209): keep the tree of the layout and resize any border",
      "✨ feat(TSQL-210): hide any panel and show it again where it was",
      "✨ feat(TSQL-1): add a key",
      "✨ feat(TSQL-212): move any panel with Ctrl+w H J K L, x, r and R",
      "✨ feat(TSQL-213): name layouts in the settings and go from one to another",
      "🐛 fix(TSQL-2): scroll the help",
      "🐛 fix(TSQL-217): keep the sizes on ctrl+w = while a panel is zoomed",
      "🐛 fix(TSQL-204): take a count typed inside a key sequence",
      "🐛 fix(TSQL-216): drop a layout message once the screen makes it untrue",
      "📝 docs(TSQL-205): design a layout where any panel goes anywhere",
      "✨ feat(TSQL-214)!: drop a key of the layout",
    )
    const order = [...text.matchAll(/^## .*|\(abc\d+\)$/gm)].map(([line]) => line)
    assert.deepEqual(order, [
      "## Breaking changes",
      "(abc12)",
      "## Features",
      "(abc1)",
      "(abc5)",
      "(abc3)",
      "(abc6)",
      "(abc2)",
      "(abc4)",
      "## Bug fixes",
      "(abc9)",
      "(abc8)",
      "(abc7)",
    ])
    // The keys are Markdown code, not escaped as a subject is.
    assert.match(text, /^- put each panel .* `:layout 5 \| 6` .*\/docs\/layout\.md\)/m)
    assert.match(text, /^- a number typed after `Ctrl\+w` counts/m)
    // v0.1.3 had this bug, unlike the one of TSQL-216.
    assert.match(text, /^- `Ctrl\+w =` in a zoomed panel no longer resets the sizes/m)
  })

  test("tell MySQL and MariaDB, what to know first, then what changes for the others", () => {
    const text = notes(
      "✨ feat(TSQL-190): log in to MySQL and MariaDB",
      "✨ feat(TSQL-199): close the backticks that quote a name",
      "✨ feat(TSQL-199): open MySQL and MariaDB servers",
      "👷 ci(TSQL-227): build the app once for the tests of a run",
      "🐛 fix(TSQL-229): destroy the TLS socket before the one below it",
      "✅ test(TSQL-230): give the slow runners more time",
    )
    assert.deepEqual(text.match(/^## .*/gm), ["## Features", "## Bug fixes", "## Maintenance"])
    assert.match(text, /^## Bug fixes\n\n- .* runs on Node: .* PostgreSQL .* \(abc4\)$/m)
    assert.match(text, /^## Maintenance\n\n- .* \(abc3\)\n- .* \(abc5\)$/m)
    const features = text.split("\n").filter((line) => line.startsWith("- ") && /2\)$/.test(line))
    const order = [
      /^- \*\*open MySQL and MariaDB servers\*\*: .*`engine = "mysql"`.*`DATABASE_URL`/,
      /MySQL 8\.4 and 9, and on MariaDB 10\.11 and 11/,
      /read-only profile/,
      /`allow_cleartext_password = true`/,
      /MyISAM or Aria.*`:import`.*GTIDs/,
      /\*\*What changes from v0\.2\.0 with PostgreSQL and SQLite\*\*.*`N`/,
      /`DATABASE_URL`/,
      /download is larger.* on Windows/,
    ]
    assert.equal(features.length, order.length)
    for (const [index, pattern] of order.entries()) {
      assert.match(features[index] ?? "", pattern)
    }
    assert.doesNotMatch(text, /abc0|abc1/)

    // The places that the notes link to, in the documents of this version.
    const links = [...text.matchAll(/\/blob\/v0\.3\.0\/([\w/.]+)#([\w-]+)\)/g)]
    assert.equal(links.length, text.match(/\]\(https:/g)?.length)
    for (const [, file = "", anchor = ""] of links) {
      const headings = readFileSync(join(root, file), "utf8").match(/^#+ .*/gm) ?? []
      const anchors = headings.map((heading) =>
        heading
          .replace(/^#+ /, "")
          .toLowerCase()
          .replace(/[^\w -]/g, "")
          .replaceAll(" ", "-"),
      )
      assert.ok(anchors.includes(anchor), `${file}#${anchor}`)
    }
  })

  test("tell SQLite files first, then what changes with PostgreSQL, and no other engine", () => {
    const text = notes(
      "♻️ refactor(TSQL-179): ask the engine which column names a row",
      "✨ feat(TSQL-184): read the catalog of a SQLite file",
      "✨ feat(TSQL-190): log in to MySQL and MariaDB",
      "✨ feat(TSQL-196): show the digits that matter of a small cost",
      "✨ feat(TSQL-196): read the plans of MySQL",
      "🐛 fix(TSQL-221): listen only to the signals that Windows has",
      "✨ feat(TSQL-188): add SQLite to the app",
      "✨ feat(TSQL-188): open a file from the command line or DATABASE_URL",
      "✨ feat(TSQL-188): fill in a profile of a file in the form",
      "✨ feat(TSQL-188): print the engine of a profile",
      "👷 ci(TSQL-220): keep unshipped engines from stopping a release",
      "🐛 fix(TSQL-224): write a file of the repository relative behind a short name",
      "✨ feat(TSQL-189): tell of SQLite files in the help and the agent guide",
      "📝 docs(TSQL-189): say what PostuiSQL does with SQLite files",
      "⚡ perf(TSQL-223): seal the MySQL password without the keys of Node",
      "✨ feat(TSQL-225): read the rows of MySQL",
    )
    const order = [...text.matchAll(/^## .*|\(abc\d+\)$/gm)].map(([line]) => line)
    assert.deepEqual(order, [
      "## Features",
      "(abc7)",
      "(abc8)",
      "(abc12)",
      "(abc9)",
      "(abc3)",
      "(abc6)",
      "## Maintenance",
      "(abc0)",
    ])
    assert.match(text, /^## Features\n\n- \*\*open SQLite files\*\*.* `postuisql notes\.db`/)
    assert.doesNotMatch(text, /mysql|mariadb/i)
    // The sections of the README that the notes link to.
    const readme = readFileSync(join(root, "README.md"), "utf8")
    const anchors = [...text.matchAll(/README\.md#([\w-]+)\)/g)].map(([, anchor]) => anchor)
    assert.deepEqual(anchors, ["sqlite-files", "known-limits"])
    for (const anchor of anchors) {
      assert.ok(readme.includes(`](#${anchor})`), anchor)
    }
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

  test("reads which files each commit changes", () => {
    const work = repository("feat: one", "v0.1.0")
    for (const [subject, path] of [
      ["feat: draw a clip", "media/été.ts"],
      ["feat: add a key", "src/key.ts"],
      ["fix: a test", "test/key.test.ts"],
    ] as const) {
      mkdirSync(dirname(join(work, path)), { recursive: true })
      writeFileSync(join(work, path), "")
      git(work, "add", path)
      git(work, "commit", "--quiet", "-m", subject)
    }
    git(work, "tag", "v0.1.1")
    const { status, stderr, notes } = release(work, "v0.1.1")
    assert.equal(status, 0, stderr)
    assert.match(
      notes(),
      /^## Features\n\n- add a key \(\w+\)\n\n## Maintenance\n\n- a test \(\w+\)\n\nFull list/,
    )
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
    refused(work, ["v0.2.0"], /git .*log .* failed/)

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

  // Bash is not always there on Windows, and this job runs on Linux.
  describe("on npm", { skip: process.platform === "win32" }, () => {
    const steps = npm.split(/^ {6}- /m).slice(1)
    const publishStep = "Publish the packages"
    const version = "1.2.3-rc.1"
    const artifacts = join(directory, "artifacts")

    /** The files that the workflow must publish, in this order, and the package that each holds. */
    const expected = [
      ...targets
        .map((target) => ({
          file: `npm-${target.name}/postuisql-${target.platform}-${target.arch}-${version}.tgz`,
          name: `@postuisql/${target.platform}-${target.arch}`,
        }))
        .sort((a, b) => (a.file < b.file ? -1 : 1)),
      { file: `npm-linux-x64/postuisql-cli-${version}.tgz`, name: "@postuisql/cli" },
    ]
    const names = expected.map(({ name }) => name)

    before(() => {
      const executable = join(directory, "program")
      writeFileSync(executable, "program")
      const content = { executable, license: join(root, "LICENSE"), thirdPartyLicenses: "tui\n" }
      const main = createMainPackage(version, directory)
      for (const target of targets) {
        const artifact = join(artifacts, `npm-${target.name}`)
        createTargetPackage(target, version, content, artifact)
        cpSync(main, join(artifact, basename(main)))
      }
    })

    /** Runs the script of a step as GitHub does, in a directory that holds the packages. */
    async function runStep(name: string, env: Record<string, string>) {
      const work = mkdtempSync(join(directory, "step-"))
      const step = steps.find((each) => each.startsWith(`name: ${name}\n`)) ?? ""
      const [, script = ""] = /^ {8}run: \|\n((?: {10}.*\n|\n)+)/m.exec(step) ?? []
      writeFileSync(join(work, "script.sh"), script.replace(/^ {10}/gm, ""))
      cpSync(artifacts, join(work, "packages"), { recursive: true })
      const output = join(work, "output")
      writeFileSync(output, "")
      const child = spawn("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "script.sh"], {
        cwd: work,
        env: { ...process.env, GITHUB_OUTPUT: output, ...env },
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 120_000,
      })
      const [stdout, stderr, [status]] = await Promise.all([
        text(child.stdout),
        text(child.stderr),
        once(child, "close"),
      ])
      return { status, stdout, stderr, output: readFileSync(output, "utf8") }
    }

    /** Runs the step that publishes with a stand-in for npm that notes its arguments. */
    async function publishWithStandIn(prerelease: boolean, published = "") {
      const bin = mkdtempSync(join(directory, "bin-"))
      const calls = join(bin, "calls")
      writeFileSync(
        join(bin, "npm"),
        `#!/bin/sh
echo "$@" >> "${calls}"
if [ "$1 $2" = "view ${published}" ]; then echo "${version}"; fi
`,
        { mode: 0o755 },
      )
      const { status, stdout, stderr } = await runStep(publishStep, {
        PATH: `${bin}:${process.env.PATH}`,
        PRERELEASE: String(prerelease),
      })
      assert.equal(status, 0, stderr)
      return { stdout, calls: readFileSync(calls, "utf8").split("\n").slice(0, -1) }
    }

    /**
     * Runs the step with the real npm, on a registry of this test that gives each answer of
     * `refusals` once, then accepts. Returns what it received.
     */
    async function publishOnRegistry(refusals: Record<string, number>) {
      const received: { name: string; tags: unknown; access: unknown }[] = []
      const left = new Map(Object.entries(refusals))
      const server = createServer(async (request, response) => {
        const body = await text(request)
        const answer = (code: number, message: string) =>
          response.writeHead(code, { "content-type": "application/json" }).end(message)
        if (request.method !== "PUT") {
          answer(404, "{}")
          return
        }
        const { name, "dist-tags": tags, access } = JSON.parse(body)
        assert.equal(decodeURIComponent(request.url ?? ""), `/${name}`)
        const refusal = left.get(name)
        left.delete(name)
        if (refusal === undefined) {
          received.push({ name, tags, access })
        }
        answer(refusal ?? 201, refusal === undefined ? "{}" : '{"error":"refused by the test"}')
      })
      await once(server.listen(0, "127.0.0.1"), "listening")
      try {
        const { port } = server.address() as AddressInfo
        const config = mkdtempSync(join(directory, "npm-config-"))
        const userconfig = join(config, "npmrc")
        writeFileSync(userconfig, `//127.0.0.1:${port}/:_authToken=not-a-token\n`)
        const result = await runStep(publishStep, {
          PRERELEASE: "true",
          npm_config_registry: `http://127.0.0.1:${port}`,
          npm_config_userconfig: userconfig,
          npm_config_globalconfig: join(config, "global-npmrc"),
          npm_config_cache: join(config, "cache"),
          npm_config_update_notifier: "false",
          npm_config_fetch_retry_mintimeout: "10",
          npm_config_fetch_retry_maxtimeout: "10",
        })
        return { ...result, received }
      } finally {
        server.close()
      }
    }

    test("does nothing and says so without the token", async () => {
      const without = await runStep("Look for the npm token", { NPM_TOKEN: "" })
      assert.deepEqual([without.status, without.output], [0, "found=false\n"])
      assert.match(without.stdout, /^::notice .*Add an NPM_TOKEN secret/)
      const found = await runStep("Look for the npm token", { NPM_TOKEN: "secret" })
      assert.deepEqual(found, { status: 0, output: "found=true\n", stdout: "", stderr: "" })

      const [look, ...others] = steps
      assert.match(look ?? "", /^name: Look for the npm token\n {8}id: token\n/)
      assert.ok(others.length > 0)
      for (const step of others) {
        assert.match(step, /^( {8})?if: steps\.token\.outputs\.found == 'true'$/m)
      }
    })

    test("publishes the package of each system by its name, then @postuisql/cli", async () => {
      const { calls } = await publishWithStandIn(false)
      assert.deepEqual(
        calls,
        expected.flatMap(({ file, name }) => [
          `view ${name}@${version} version`,
          `publish ./packages/${file} --access public --tag latest`,
        ]),
      )
    })

    test("does not make a pre-release the version that npm installs", async () => {
      const { calls } = await publishWithStandIn(true)
      const publishes = calls.filter((call) => call.startsWith("publish "))
      assert.equal(publishes.length, expected.length)
      for (const call of publishes) {
        assert.match(call, / --access public --tag next$/)
      }
    })

    test("skips what an earlier run has published", async () => {
      const { calls, stdout } = await publishWithStandIn(false, `@postuisql/linux-x64@${version}`)
      assert.equal(stdout, `@postuisql/linux-x64@${version} is already published.\n`)
      const publishes = calls.filter((call) => call.startsWith("publish "))
      assert.equal(publishes.length, expected.length - 1)
      assert.doesNotMatch(publishes.join("\n"), /postuisql-linux-x64-/)
    })

    test("gets the packages accepted by a registry, which can be busy at first", async () => {
      const busy = { "@postuisql/darwin-arm64": 429, "@postuisql/cli": 503 }
      const { status, stderr, received } = await publishOnRegistry(busy)
      assert.equal(status, 0, stderr)
      assert.deepEqual(
        received,
        names.map((name) => ({ name, tags: { next: version }, access: "public" })),
      )
      // The settings of the job, which the test cannot see at work with its short waits.
      assert.match(npm, /^ {10}npm_config_fetch_retries: [2-5]$/m)
    })

    test("stops at a refusal, with the message of npm, before @postuisql/cli", async () => {
      const refused = names[1] ?? ""
      const { status, stderr, received } = await publishOnRegistry({ [refused]: 403 })
      assert.equal(status, 1)
      assert.match(stderr, /npm error code E403\n.*refused by the test/)
      assert.deepEqual(
        received.map(({ name }) => name),
        names.slice(0, 1),
      )
    })
  })
})
