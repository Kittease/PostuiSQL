import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { FakeConfig, sampleProfiles } from "./core/fakes/index.ts"
import { offerOf, serverOf, startOf } from "./launch.ts"
import type { System } from "./pg/params.ts"

const noNote = async (line: string) => assert.fail(line)

function system(env: Record<string, string> = {}): System {
  return { platform: "linux", env, homeDirectory: "/home/ada", userName: "ada" }
}

describe("a profile", () => {
  test("is found by name, the one of the repository first", async () => {
    const config = new FakeConfig()
    const [local] = sampleProfiles
    assert.ok(local)
    config.profiles.items = [{ ...local, scope: "user" }, local]
    assert.deepEqual(await startOf("shop-local", config, noNote), {
      kind: "profile",
      profile: local,
    })
  })

  test("that does not exist is a usage error with the names there are", async () => {
    await assert.rejects(startOf("shop-locla", new FakeConfig(), noNote), {
      exitCode: 2,
      message:
        'There is no usable profile "shop-locla". Did you mean "shop-local"? Available profiles: shop-local, shop-staging, shop-prod.',
    })
  })

  test("is refused with what is wrong in the files", async () => {
    const config = new FakeConfig()
    config.profiles.items = []
    config.profiles.problems = [{ file: "p.toml", line: 1, key: "a", message: "p.toml:1: wrong" }]
    const notes: string[] = []
    const note = async (line: string) => {
      notes.push(line)
    }
    await assert.rejects(startOf("shop", config, note), /nor any other/)
    assert.deepEqual(notes, ["warning: p.toml:1: wrong"])
  })
})

describe("a URL", () => {
  test("says where to connect, with its password apart", () => {
    const url =
      "postgres://eve:pa%40ss@db:5433/shop?sslmode=require&connect_timeout=5&application_name=job&options=-c%20geqo%3Doff&keepalives=1"
    const server = serverOf(url, system({ PGPASSWORD: "other" }))
    assert.equal(server.password?.reveal(), "pa@ss")
    assert.deepEqual(
      { ...server, password: null },
      {
        target: {
          host: "db",
          port: 5433,
          database: "shop",
          user: "eve",
          sslMode: "require",
          sslRootCert: null,
          readOnly: false,
        },
        password: null,
        options: { timeoutMs: 5000, applicationName: "job", serverOptions: "-c geqo=off" },
        warnings: ['The connection option "keepalives" is not supported and was ignored.'],
      },
    )
  })

  test("is completed by the environment, whose password is left to who looks for it", () => {
    const { target, password, options } = serverOf(
      "postgresql://db",
      system({ PGUSER: "eve", PGDATABASE: "shop", PGPORT: "1", PGPASSWORD: "hunter2" }),
    )
    assert.deepEqual([target.user, target.database, target.port], ["eve", "shop", 1])
    assert.equal(password, null)
    assert.equal(options.timeoutMs, undefined)
  })

  for (const [url, message] of [
    ["oracle://eve:hunter2@db/shop", /must start with postgres:\/\//],
    ["postgres://eve:hunter2@db:port/shop", /port in the connection URL/],
    ["postgres://eve:hunter2@x@db/shop", /unexpected "@"/],
  ] as const) {
    test(`that is wrong is a usage error without the password: ${url}`, async () => {
      await assert.rejects(startOf(url, new FakeConfig(), noNote), (error: Error) => {
        assert.match(error.message, message)
        assert.doesNotMatch(error.message, /hunter2/)
        assert.equal((error as { exitCode?: number }).exitCode, 2)
        return true
      })
    })
  }
})

describe("DATABASE_URL", () => {
  /** What is offered in `/work/shop`, with that value in the environment and that `.env` file. */
  function offer(DATABASE_URL: string | undefined, file: string | null = null) {
    const environment = {
      platform: "linux" as const,
      env: { HOME: "/home/ada", DATABASE_URL },
      cwd: "/work/shop",
      home: "/home/ada",
      isDirectory: () => false,
      realPath: (path: string) => path,
    }
    const files = {
      isFile: (path: string) => file !== null && path === "/work/shop/.env",
      exists: () => false,
      readText: async () => file,
    }
    return offerOf(environment, files, undefined, system({ PGUSER: "eve" }))
  }

  test("is offered under the name of its source, with its password apart", async () => {
    const url = "postgresql://eve:pa%40ss@db/shop?schema=public"
    for (const [name, found] of [
      ["DATABASE_URL", await offer(url, "DATABASE_URL=postgres://other")],
      [".env", await offer(undefined, `export DATABASE_URL="${url}"`)],
    ] as const) {
      assert.equal(found.problem, null)
      assert.equal(found.temporary?.name, name)
      const { server } = found.temporary ?? {}
      assert.deepEqual([server?.target.host, server?.target.database], ["db", "shop"])
      assert.equal(server?.password?.reveal(), "pa@ss")
      assert.deepEqual(server?.warnings, [
        'The connection option "schema" is not supported and was ignored.',
      ])
      assert.doesNotMatch(JSON.stringify(found), /pa(@|%40)ss/)
    }
  })

  test("is completed by the PG* variables", async () => {
    const { temporary } = await offer("postgres://db/shop")
    assert.equal(temporary?.server.target.user, "eve")
  })

  test("is not offered when there is none, or for another database system", async () => {
    const none = { temporary: null, problem: null }
    assert.deepEqual(await offer(undefined), none)
    for (const url of ["oracle://a:b@db/shop", "file:./dev.db", "prisma+postgres://a/?key=b"]) {
      assert.deepEqual(await offer(url, "DATABASE_URL=postgres://db/shop"), none, url)
    }
  })

  test("that is wrong is told without its password", async () => {
    for (const [value, file, message] of [
      ["eve:hunter2@db/shop?sslmode=require", null, /^The DATABASE_URL of the environment was not/],
      ["postgresql+asyncpg://eve:hunter2@db/shop", null, /must start with postgres:/],
      ["postgres://eve:hunter2@db:port/shop", null, /port in the connection URL/],
      [undefined, "DATABASE_URL=postgres://eve:hunter2@x@db/shop", /of \.env was not used\. The/],
      [undefined, "\nDATABASE_URL='postgres://eve:hunter2@db", /line 2 of \/work\/shop\/\.env has/],
    ] as const) {
      const { temporary, problem } = await offer(value, file)
      assert.equal(temporary, null)
      assert.match(problem ?? "", message)
      assert.doesNotMatch(problem ?? "", /hunter2/)
    }
  })
})
