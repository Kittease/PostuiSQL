// `postuisql <file>`, `postuisql sqlite:<file>`, and a `DATABASE_URL` that leads to a file.
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, test } from "node:test"
import { FakeConfig } from "./core/fakes/index.ts"
import { fileTarget } from "./core/index.ts"
import { offerOf, startOf } from "./launch.ts"

const noNote = async (line: string) => assert.fail(line)
const folder = mkdtempSync(join(tmpdir(), "postuisql-"))
after(() => rmSync(folder, { recursive: true, force: true }))

const notes = join(folder, "my notes é #1 50%.db")
const bare = join(folder, "notes")
writeFileSync(notes, "")
writeFileSync(bare, "")
writeFileSync(join(folder, "text.db"), "not a database")

const opened = (path: string) => ({
  kind: "server" as const,
  server: {
    target: fileTarget("sqlite", path, false),
    password: null,
    options: {},
    warnings: [],
  },
})

describe("the command line", () => {
  test("opens a file by its path, whatever its name, and by its URL", async () => {
    const config = new FakeConfig()
    for (const [word, path] of [
      [notes, notes],
      [bare, bare],
      [`sqlite:${notes}`, notes],
      [`sqlite://${notes}`, notes],
      // The connection says that this one is not there.
      [`sqlite:${join(folder, "new")}`, join(folder, "new")],
    ] as const) {
      assert.deepEqual(await startOf(word, config, noNote), opened(path), word)
    }
  })

  test("looks for a saved profile first, even one that is named as a file", async () => {
    const config = new FakeConfig()
    const [local] = config.profiles.items
    assert.ok(local)
    config.profiles.items = [{ ...local, name: notes }]
    const start = await startOf(notes, config, noNote)
    assert.equal(start.kind, "profile")
  })

  test("says where it looked for a word that can only be a file", async () => {
    for (const word of [join(folder, "missing.db"), join(folder, "text.db")]) {
      await assert.rejects(startOf(word, new FakeConfig(), noNote), {
        exitCode: 2,
        message: `There is no profile "${word}", and ${word} is not a SQLite file that can be read. Check its path.`,
      })
    }
    // Any other word is the name of a profile, as before.
    await assert.rejects(startOf("shop-locla", new FakeConfig(), noNote), /Did you mean/)
  })

  test("refuses a URL without a file", async () => {
    await assert.rejects(startOf("sqlite:", new FakeConfig(), noNote), {
      exitCode: 2,
      message: /names no file/,
    })
  })
})

describe("DATABASE_URL", () => {
  const api = join(folder, "api")
  mkdirSync(api)

  /** What is offered in a folder of the project, with a `.env` file in the one above. */
  function offer(DATABASE_URL: string | undefined, file: string | null = null) {
    const environment = {
      platform: process.platform,
      env: { HOME: join(folder, "home"), DATABASE_URL },
      cwd: api,
      home: join(folder, "home"),
      isDirectory: (path: string) => path === join(folder, ".git"),
      realPath: (path: string) => path,
    }
    const files = {
      isFile: (path: string) => file !== null && path === join(folder, ".env"),
      exists: (path: string) => path === join(folder, ".git"),
      readText: async () => file,
    }
    return offerOf(environment, files)
  }

  test("of a .env file starts a relative path from the folder of that file", async () => {
    const { temporary, problem } = await offer(
      undefined,
      `DATABASE_URL="sqlite:my notes é #1 50%.db"`,
    )
    assert.equal(problem, null)
    assert.equal(temporary?.server.target.database, notes)
    assert.equal(temporary?.server.target.engine, "sqlite")
  })

  test("of the environment starts it from the current directory", async () => {
    const { temporary } = await offer("sqlite:../notes")
    assert.equal(temporary?.server.target.database, bare)
  })

  test("of a file that is not there, or of another program, offers nothing and says nothing", async () => {
    for (const url of [
      "sqlite:gone.db",
      "sqlite://../text.db",
      "file:./dev.db",
      "oracle://eve@db/shop",
    ]) {
      assert.deepEqual(await offer(url), { temporary: null, problem: null }, url)
    }
  })
})
