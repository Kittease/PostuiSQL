import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { FakeConfig, sampleProfiles } from "./core/fakes/index.ts"
import { serverOf, startOf } from "./launch.ts"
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
    ["mysql://eve:hunter2@db/shop", /must start with postgres:\/\//],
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
