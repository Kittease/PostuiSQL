import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, test } from "node:test"
import { type EnvFiles, findDatabaseUrl, systemEnvFiles } from "./database-url.ts"
import type { PathEnvironment } from "./paths.ts"

/** A Linux machine whose working directory is `/home/ada/shop/api/src`. */
function linux(DATABASE_URL?: string): PathEnvironment {
  return {
    platform: "linux",
    env: { HOME: "/home/ada", DATABASE_URL },
    cwd: "/home/ada/shop/api/src",
    home: "/home/ada",
    isDirectory: () => false,
    realPath: (path) => path,
  }
}

/** Files in memory. A text of null is something that cannot be read as a file. */
function disk(contents: Record<string, string | null>): EnvFiles {
  return {
    isFile: (path) => typeof contents[path] === "string",
    exists: (path) => contents[path] !== undefined,
    readText: async (path) => contents[path] ?? null,
  }
}

const line = (host: string) => `DATABASE_URL=postgres://ada:hunter2@${host}/shop\n`
const url = (host: string) => `postgres://ada:hunter2@${host}/shop`

describe("the order", () => {
  const files = disk({
    "/home/ada/shop/api/src/.env": line("src"),
    "/home/ada/shop/api/.env": line("api"),
  })

  test("is the environment first", async () => {
    assert.deepEqual(await findDatabaseUrl(linux(url("env")), files), {
      name: "DATABASE_URL",
      url: url("env"),
      problem: null,
    })
  })

  test("is then the .env of the working directory, also when the variable is empty", async () => {
    for (const value of [undefined, ""]) {
      const found = await findDatabaseUrl(linux(value), files)
      assert.deepEqual(found, { name: ".env", url: url("src"), problem: null })
    }
  })

  test("is then the nearest one above that has the variable", async () => {
    const above = disk({
      "/home/ada/shop/api/src/.env": null,
      "/home/ada/shop/api/.env": "PORT=80\n",
      "/home/ada/shop/.env": line("shop"),
      "/home/ada/.env": line("home"),
    })
    const found = await findDatabaseUrl(linux(), above)
    assert.deepEqual(found, { name: "../../.env", url: url("shop"), problem: null })
  })

  test("starts from another directory when one is given", async () => {
    const found = await findDatabaseUrl(linux(), files, "..")
    assert.deepEqual([found?.name, found?.url], [".env", url("api")])
  })
})

describe("the end of the search", () => {
  test("is the root of the repository, whose .env is read", async () => {
    const contents = { "/home/ada/shop/api/.git": null, "/home/ada/shop/.env": line("shop") }
    assert.equal(await findDatabaseUrl(linux(), disk(contents)), null)
    const root = { ...contents, "/home/ada/shop/api/.env": line("api") }
    assert.equal((await findDatabaseUrl(linux(), disk(root)))?.name, "../.env")
  })

  test("is the home directory, whose .env is read", async () => {
    assert.equal(await findDatabaseUrl(linux(), disk({ "/home/.env": line("root") })), null)
    const home = await findDatabaseUrl(linux(), disk({ "/home/ada/.env": line("home") }))
    assert.equal(home?.name, "../../../.env")
  })

  test("is the root of the filesystem outside of the home directory", async () => {
    const outside = { ...linux(), cwd: "/srv/shop" }
    assert.equal((await findDatabaseUrl(outside, disk({ "/.env": line("a") })))?.name, "../../.env")
    assert.equal(await findDatabaseUrl(outside, disk({})), null)
  })
})

describe("a file that is wrong", () => {
  test("is told with its line, and the search ends there", async () => {
    const files = disk({
      "/home/ada/shop/api/.env": '# db\nDATABASE_URL="postgres://ada:hunter2@api/shop',
      "/home/ada/shop/.env": line("shop"),
    })
    assert.deepEqual(await findDatabaseUrl(linux(), files), {
      name: "../.env",
      url: "",
      problem:
        "DATABASE_URL was not read: line 2 of /home/ada/shop/api/.env has a quote that is not closed.",
    })
  })

  test("is told when it is not text, on the disk", async () => {
    const directory = mkdtempSync(join(tmpdir(), "postuisql-"))
    try {
      const environment = { ...linux(), platform: process.platform, cwd: directory }
      mkdirSync(join(directory, "venv", ".env"), { recursive: true })
      writeFileSync(join(directory, ".env"), Buffer.from([0x41, 0xff, 0x0a]))
      const files = systemEnvFiles()
      const found = await findDatabaseUrl(environment, files, "venv")
      assert.equal(found?.name, "../.env")
      assert.match(found?.problem ?? "", /not UTF-8 text/)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
