import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createFakeServices, sampleProfiles } from "../../core/fakes/index.ts"
import type { Profile } from "../../core/index.ts"
import { runInMemory } from "../testing.ts"
import { commands } from "./index.ts"

function profile(scope: Profile["scope"], name: string, host: string): Profile {
  return {
    scope,
    name,
    host,
    port: 5432,
    database: "shop",
    user: "ada",
    sslMode: "verify-ca",
    sslRootCert: "/work/ca.pem",
    readOnly: true,
  }
}

function documented(name: string): string[] {
  const command = commands.find((candidate) => candidate.name === name)
  return (command?.output ?? []).map((key) => key.name)
}

describe("profiles list", () => {
  test("prints every profile with the documented keys", async () => {
    const { status, stdout, stderr } = await runInMemory(["profiles", "list", "--format=json"], {
      commands,
    })
    assert.equal(status, 0)
    assert.equal(stderr, "")
    const rows: Record<string, unknown>[] = JSON.parse(stdout)
    assert.deepEqual(
      rows.map((row) => row.name),
      sampleProfiles.map((each) => each.name),
    )
    assert.deepEqual(rows[2], {
      name: "shop-prod",
      scope: "user",
      host: "db.example.com",
      port: 5432,
      database: "shop",
      user: "postgres",
      sslmode: "verify-full",
      read_only: true,
      engine: "postgresql",
      ssh: null,
    })
    assert.deepEqual(Object.keys(rows[0] ?? {}), documented("profiles list"))
  })

  test("gives the SSH server of a profile in the last key, as profiles show does", async () => {
    const services = createFakeServices()
    services.config.profiles.items = [
      { ...profile("repo", "shop", "db.internal"), ssh: "ada@bastion:2222" },
    ]
    for (const command of ["list", "show shop"]) {
      const words = ["profiles", ...command.split(" ")]
      const json = await runInMemory([...words, "--format=json"], { commands, services })
      const [row] = JSON.parse(json.stdout)
      assert.equal(row.ssh, "ada@bastion:2222")
      assert.equal(Object.keys(row).at(-1), "ssh")
      const csv = await runInMemory([...words, "--format=csv"], { commands, services })
      assert.match(csv.stdout, /,engine,ssh\r?\n.*,postgresql,ada@bastion:2222\r?\n$/)
    }
  })

  test("lists the profile that each name stands for, and reports the files at fault", async () => {
    const services = createFakeServices()
    services.config.profiles.items = [
      profile("repo", "shop", "repo.example.com"),
      profile("user", "shop", "home.example.com"),
      profile("user", "blog", "blog.example.com"),
    ]
    services.config.profiles.problems = [
      { file: "/p.toml", line: 3, key: "profiles.old.prot", message: "/p.toml:3: No\x1b[2J." },
    ]
    const { status, stdout, stderr } = await runInMemory(["profiles", "list", "--format=csv"], {
      commands,
      services,
    })
    assert.equal(status, 0)
    assert.match(stdout, /shop,repo,repo\.example\.com[\s\S]*blog,user,blog\.example\.com/)
    assert.doesNotMatch(stdout, /home\.example\.com/)
    assert.equal(stderr, "warning: /p.toml:3: No\\x1b[2J.\n")
  })

  test("without profiles is an empty list", async () => {
    const services = createFakeServices()
    services.config.profiles.items = []
    const result = await runInMemory(["profiles", "list", "--format=json"], { commands, services })
    assert.deepEqual([result.status, result.stdout], [0, "[]\n"])
  })
})

describe("profiles show", () => {
  test("prints one profile, and never its password", async () => {
    const services = createFakeServices()
    services.config.profiles.items = [profile("repo", "shop", "db.example.com")]
    await services.secrets.set({ scope: "repo", name: "shop" }, "hunter2")
    for (const format of ["json", "csv", "table"]) {
      const { status, stdout, stderr } = await runInMemory(
        ["profiles", "show", "shop", "--format", format],
        { commands, services, env: { PGPASSWORD: "hunter2" } },
      )
      assert.equal(status, 0)
      assert.match(stdout, /db\.example\.com/)
      assert.doesNotMatch(stdout + stderr, /hunter2/)
      if (format === "json") {
        const [row] = JSON.parse(stdout)
        assert.equal(row.sslrootcert, "/work/ca.pem")
        assert.deepEqual(Object.keys(row), documented("profiles show"))
      }
    }
  })

  test("refuses an unknown name with the available ones", async () => {
    const { status, stdout, stderr } = await runInMemory(["profiles", "show", "shop-locl"], {
      commands,
    })
    assert.equal(status, 2)
    assert.equal(stdout, "")
    assert.match(stderr, /Did you mean "shop-local"\?/)
    assert.match(stderr, /Available profiles: shop-local, shop-staging, shop-prod\./)
  })

  test("says where to add a profile when there is none", async () => {
    const services = createFakeServices()
    services.config.profiles.items = []
    const result = await runInMemory(["profiles", "show", "shop"], { commands, services })
    assert.equal(result.status, 2)
    assert.match(result.stderr, /Add one to \.postuisql\/profiles\.toml/)
  })

  test("refuses a URL without repeating it", async () => {
    const url = "postgres://me:hunter2@localhost/shop"
    const { status, stderr } = await runInMemory(["profiles", "show", url], { commands })
    assert.equal(status, 2)
    assert.match(stderr, /not a URL/)
    assert.doesNotMatch(stderr, /hunter2|localhost/)
  })
})
