// PostuiSQL as its users run it, on real files: the command line, then the interface in a terminal.
// No server is needed, and no password is asked.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { after, describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { removeFolder } from "../../../src/config/disk.ts"
import { fileName } from "../../helpers/sqlite.ts"
import { runInTerminal, withoutTerminal } from "../../helpers/terminal.ts"

const main = fileURLToPath(new URL("../../../src/main.ts", import.meta.url))
const root = realpathSync(mkdtempSync(join(tmpdir(), "postuisql-sqlite-")))
after(() => removeFolder(root))

const home = join(root, "home")
const shop = join(root, "shop")
const data = join(shop, "data")
const file = join(data, fileName)
for (const folder of [home, data, join(shop, ".postuisql"), join(shop, ".git")]) {
  mkdirSync(folder, { recursive: true })
}
const profiles = join(shop, ".postuisql", "profiles.toml")
const notes = `[profiles.notes]\nengine = "sqlite"\npath = "../data/${fileName}"\n`
writeFileSync(profiles, `${notes}\n${notes.replace("notes]", "notes-ro]")}read_only = true\n`)
const created = new DatabaseSync(file)
created.exec(`
  CREATE TABLE Notes (id INTEGER PRIMARY KEY, title TEXT);
  INSERT INTO Notes VALUES (1, 'first é'), (2, 'second');
`)
created.close()

// A password that is there for PostgreSQL must not matter.
const env = {
  PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot,
  TEMP: process.env.TEMP,
  HOME: home,
  USERPROFILE: home,
  PGPASSWORD: "hunter2",
}

function run(...args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [main, ...args], {
    // Not the folder of the repository: a relative path starts from `.postuisql/`.
    cwd: data,
    env,
    encoding: "utf8",
    timeout: 120_000,
  })
  return { status, stdout, stderr }
}

describe("the command line", () => {
  test("lists a file with its path, and without what only a server has", () => {
    const { status, stdout, stderr } = run("profiles", "list", "--format", "json")
    assert.deepEqual([status, stderr], [0, ""])
    const [first, second] = JSON.parse(stdout)
    assert.deepEqual(first, {
      name: "notes",
      scope: "repo",
      host: null,
      port: null,
      database: file,
      user: null,
      sslmode: null,
      read_only: false,
      engine: "sqlite",
      ssh: null,
    })
    assert.deepEqual(Object.keys(first).slice(-2), ["engine", "ssh"])
    assert.equal(second.read_only, true)
    const shown = JSON.parse(run("profiles", "show", "notes", "--format", "json").stdout)
    assert.deepEqual(shown, [
      {
        name: "notes",
        scope: "repo",
        host: null,
        port: null,
        database: file,
        user: null,
        sslmode: null,
        read_only: false,
        sslrootcert: null,
        engine: "sqlite",
        ssh: null,
      },
    ])
  })

  test("reads, writes when it is allowed, and describes a table", () => {
    const read = run("query", "notes", "SELECT * FROM notes", "--format", "json")
    assert.deepEqual([read.status, read.stderr], [0, ""])
    assert.deepEqual(JSON.parse(read.stdout), [
      { id: 1, title: "first é" },
      { id: 2, title: "second" },
    ])
    const refused = run("query", "notes-ro", "DELETE FROM notes", "--write")
    assert.equal(refused.status, 4, refused.stderr)
    assert.match(refused.stderr, /read-only/)
    const listed = run("schema", "list", "notes", "--format", "json")
    assert.match(listed.stdout, /"Notes"/)
    const described = run("schema", "show", "notes", "NOTES")
    assert.equal(described.status, 0, described.stderr)
    assert.match(described.stdout, /title/)
  })

  test("takes the name of a profile in a command, and no URL", () => {
    const { status, stderr } = run("query", `sqlite:${fileName}`, "SELECT 1")
    assert.equal(status, 2)
    assert.doesNotMatch(stderr, /PGPASSWORD|hunter2/)
  })
})

describe("the interface", { skip: withoutTerminal }, () => {
  for (const [name, word, place] of [
    ["the path of a file", fileName, `data/${fileName}`],
    ["the URL of a file", `sqlite:${fileName}`, `data/${fileName}`],
    ["a saved profile", "notes", "notes"],
  ] as const) {
    test(`opens ${name}, without asking for a password`, async () => {
      const before = readFileSync(profiles, "utf8")
      const program = runInTerminal([process.execPath, main, word], { cwd: data, env })
      await program.waitFor(/SQLite 3\.\d+/)
      await program.waitFor(/t Notes/)
      assert.ok(program.output().includes(place), program.output())
      assert.doesNotMatch(program.output(), /Password|hunter2/)
      program.type("q")
      assert.equal(await program.ended, 0, program.output())
      assert.equal(readFileSync(profiles, "utf8"), before)
    })
  }
})
