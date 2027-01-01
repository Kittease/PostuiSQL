// What each engine needs around it: a development server, its own integration tests, a job in CI.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, sep } from "node:path"
import { describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { developmentServers, serverOf } from "../scripts/servers.ts"
import { engines } from "../src/engines/index.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const read = (path: string) => readFileSync(join(root, path), "utf8")

/** Runs a script of ours that must stop before it reaches a server. */
function failureOf(script: string, args: readonly string[]) {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [join(root, "scripts", script), ...args],
    // Without Docker, so that a mistake cannot change the server that every checkout shares.
    { encoding: "utf8", env: { ...process.env, PATH: "" } },
  )
  assert.equal(stdout, "")
  return { status, stderr }
}

const unknown =
  'There is no development server for the engine "oracle". Use one of these: mariadb, mysql, postgresql.\n'

describe("the development servers", () => {
  test("are found by the id of their engine, and another id is refused", () => {
    for (const server of developmentServers) {
      assert.equal(serverOf(server.engine).engine, server.engine)
    }
    assert.throws(() => serverOf("oracle"), { message: unknown.trim() })
    assert.throws(() => serverOf(""), /for the engine ""/)
  })

  test("each have a job in CI that starts theirs only", () => {
    const jobs = read(".github/workflows/ci.yml").split(/^(?= {2}[a-z-]+:$)/m)
    for (const { engine, service } of developmentServers) {
      const [up, tests] =
        engine === "postgresql"
          ? ["npm run db:up", "npm run test:int"]
          : [`npm run db:up -- ${engine}`, `npm run test:engine -- ${engine}`]
      const own = jobs.filter((job) => job.includes(`- run: ${tests}\n`))
      assert.equal(own.length, 1, `ci.yml does not run ${tests} in one job`)
      if (service !== null) {
        const started = [...(own[0] ?? "").matchAll(/- run: (npm run db:up.*)$/gm)]
        assert.deepEqual(
          started.map(([, command]) => command),
          [up],
        )
      }
    }
  })

  test("npm run db:up and the others refuse an engine that has none", () => {
    for (const command of ["up", "reset", "template"]) {
      assert.deepEqual(failureOf("db.ts", [command, "oracle"]), { status: 1, stderr: unknown })
    }
    const usage = "Usage: node scripts/db.ts up | reset | template [<engine>]\n"
    for (const args of [[], ["down"], ["up", "postgresql", "oracle"]]) {
      assert.deepEqual(failureOf("db.ts", args), { status: 2, stderr: usage })
    }
  })

  test("npm run test:engine needs an engine that has one", () => {
    assert.deepEqual(failureOf("test-engine.ts", ["oracle"]), { status: 1, stderr: unknown })
    const { status, stderr } = failureOf("test-engine.ts", [])
    assert.deepEqual([status, stderr], [2, "Usage: npm run test:engine -- <engine>\n"])
  })

  for (const engine of ["mysql", "mariadb"]) {
    test(`load the seed of ${engine} on a new server, which has no account but root`, {
      skip: process.platform === "win32" && "the docker of this test is a shell script",
    }, (t) => {
      const directory = mkdtempSync(join(tmpdir(), "postuisql-"))
      t.after(() => rmSync(directory, { recursive: true, force: true }))
      // Refuses the account of the seed until root has created it, and answers nothing else.
      const docker = `#!/bin/sh
sql=$(cat)
case "$*" in
  *--user=root*)
    case "$sql" in *"CREATE USER IF NOT EXISTS postuisql "*) : > "${directory}/created" ;; esac ;;
  *)
    [ -e "${directory}/created" ] || { echo "Access denied for user 'postuisql'" >&2; exit 1; } ;;
esac
`
      writeFileSync(join(directory, "docker"), docker, { mode: 0o755 })
      const { status, stderr } = spawnSync(
        process.execPath,
        [join(root, "scripts", "db.ts"), "template", engine],
        { encoding: "utf8", env: { ...process.env, PATH: `${directory}:${process.env.PATH}` } },
      )
      assert.deepEqual({ status, stderr }, { status: 0, stderr: "" })
      assert.ok(existsSync(join(directory, "created")))
    })
  }
})

/**
 * The engines that are in the app before what is checked below, with the ticket that brings it. The
 * test fails as soon as the checks are there: take the engine away from this list then.
 */
const expected: ReadonlyMap<string, string> = new Map([["sqlite", "TSQL-189"]])

describe("every engine", () => {
  for (const { id } of engines) {
    const ticket = expected.get(id)
    if (ticket !== undefined) {
      test(`${id} waits for ${ticket}`, () => {
        const checks = `test/engines/${id}/checks.int.test.ts`
        assert.equal(existsSync(join(root, checks)), false, `${checks} is there`)
        assert.equal(
          developmentServers.some(({ engine }) => engine === id),
          false,
        )
      })
      continue
    }
    test(`${id} has a server, passes the common checks, and has a job in CI`, () => {
      assert.equal(serverOf(id).engine, id)
      const checks = `test/engines/${id}/checks.int.test.ts`
      assert.ok(existsSync(join(root, checks)), `${checks} is missing`)
      assert.match(read(checks), /^checkEngine\(/m)
      assert.match(read(`test/engines/${id}/native.int.test.ts`), /^passNatively\(/m)
      const command = id === "postgresql" ? "npm run test:int" : `npm run test:engine -- ${id}`
      const steps = read(".github/workflows/ci.yml").split(/\r?\n/)
      assert.ok(steps.includes(`      - run: ${command}`), `ci.yml does not run ${command}`)
    })
  }
})

describe("npm run test:int", () => {
  const { scripts }: { scripts: Record<string, string> } = JSON.parse(read("package.json"))
  const command = scripts["test:int"] ?? ""
  const patterns = [...command.matchAll(/"([^"]+)"/g)].map(([, pattern = ""]) => pattern)
  /** The files that it runs in a folder, each as often as it is found. */
  const filesIn = (cwd: string) =>
    patterns
      .flatMap((pattern) => globSync(pattern, { cwd }))
      .map((file) => file.split(sep).join("/"))
      .sort()

  test("runs every integration test once, but not those of another engine", () => {
    const all = globSync("{src,test}/**/*.int.test.ts", { cwd: root })
      .map((file) => file.split(sep).join("/"))
      .filter((file) => !/^(?:src|test)\/engines\/(?!postgresql\/)[^/]+\//.test(file))
      .sort()
    assert.ok(all.length > 50)
    assert.deepEqual(filesIn(root), all)
  })

  test("leaves out the tests that another engine would have", (t) => {
    const directory = mkdtempSync(join(tmpdir(), "postuisql-"))
    t.after(() => rmSync(directory, { recursive: true, force: true }))
    const own = [
      "src/a.int.test.ts",
      "src/engines/postgresql/a.int.test.ts",
      "src/pg/types/a.int.test.ts",
      "test/a.int.test.ts",
      "test/engines/postgresql/a.int.test.ts",
      "test/helpers/a.int.test.ts",
    ]
    for (const file of [
      ...own,
      "src/engines/mysql/a.int.test.ts",
      "src/engines/postgresql/a.test.ts",
      "test/engines/mysql/a.int.test.ts",
    ]) {
      mkdirSync(dirname(join(directory, file)), { recursive: true })
      writeFileSync(join(directory, file), "")
    }
    assert.deepEqual(filesIn(directory), own)
  })
})
