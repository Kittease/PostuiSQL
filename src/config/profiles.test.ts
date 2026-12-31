import assert from "node:assert/strict"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, test } from "node:test"
import { findByName, type Profile, type ScopedStore } from "../core/index.ts"
import { createProfileStore, type ProfileStore, type ResolvedProfile } from "./profiles.ts"

let root = ""
let directories = { user: "", repo: "" }
let store: ProfileStore

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "postuisql-"))
  directories = {
    user: join(root, "home", ".postuisql"),
    repo: join(root, "shop", ".postuisql"),
  }
  store = createProfileStore(directories)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

type Scope = Profile["scope"]
const fileOf = (scope: Scope) => join(directories[scope], "profiles.toml")
const read = (scope: Scope) => readFileSync(fileOf(scope), "utf8")

function put(scope: Scope, text: string | Buffer): void {
  mkdirSync(directories[scope], { recursive: true })
  writeFileSync(fileOf(scope), text)
}

const shop: Profile = {
  scope: "repo",
  name: "shop",
  host: "localhost",
  port: 5432,
  database: "shop",
  user: "postgres",
  sslMode: "prefer",
  sslRootCert: null,
  readOnly: false,
}

const minimal = (name: string, more = "") =>
  `[profiles.${name}]\nhost = "localhost"\ndatabase = "shop"\nuser = "postgres"\n${more}`

const handWritten = `# Shared by the team. Ask before changing.

# The database of the compose file
[profiles.shop]
port     = 5432          # published by docker
host     = "localhost"
database = 'shop'
user     = "postgres"

# Reporting replica
[profiles.replica]
user = 'reader'
host   =   "replica.example.com"   # slow
database="shop"
read_only = true
`

/** The part of the text about the replica, which no operation on another profile may change. */
const replica = handWritten.slice(handWritten.indexOf("# Reporting replica"))

describe("list", () => {
  test("finds nothing when there are no files", async () => {
    assert.deepEqual(await store.list(), { value: [], resolved: [], problems: [] })
    const outside = createProfileStore({ user: directories.user, repo: null })
    assert.deepEqual(await outside.list(), { value: [], resolved: [], problems: [] })
  })

  test("reads every field", async () => {
    put(
      "user",
      `[profiles."my shop"]
host = "::1"
port = 6543
database = "shop"
user = "ada"
sslmode = "verify-ca"
sslrootcert = "certs/ca.pem"
read_only = true
`,
    )
    const { value, problems } = await store.list()
    assert.deepEqual(problems, [])
    assert.deepEqual(value, [
      {
        scope: "user",
        name: "my shop",
        host: "::1",
        port: 6543,
        database: "shop",
        user: "ada",
        sslMode: "verify-ca",
        sslRootCert: join(directories.user, "certs", "ca.pem"),
        readOnly: true,
      },
    ])
  })

  test("fills in the keys that may be left out", async () => {
    put("repo", minimal("shop"))
    assert.deepEqual((await store.list()).value, [shop])
  })

  test("checks the server fully when the system authorities are used", async () => {
    put("repo", minimal("shop", 'sslrootcert = "system"\n'))
    const [profile] = (await store.list()).value
    assert.equal(profile?.sslRootCert, "system")
    assert.equal(profile?.sslMode, "verify-full")
  })

  test("a repository profile wins over the user one and is reported as shadowing it", async () => {
    put("user", `${minimal("mine")}\n${minimal("shop", "port = 1\n")}`)
    put("repo", `${minimal("shop", "port = 2\n")}\n${minimal("team")}`)
    const { value, resolved, problems } = await store.list()
    const short = ({ profile, shadowed }: ResolvedProfile) => [
      `${profile.scope} ${profile.name} ${profile.port}`,
      shadowed && `${shadowed.scope} ${shadowed.name} ${shadowed.port}`,
    ]
    assert.deepEqual(resolved.map(short), [
      ["repo shop 2", "user shop 1"],
      ["repo team 5432", null],
      ["user mine 5432", null],
    ])
    for (const { profile } of resolved) {
      assert.deepEqual(findByName(value, profile.name), profile)
    }
    assert.deepEqual(
      value.map(({ scope, name }) => `${scope} ${name}`),
      ["repo shop", "repo team", "user mine", "user shop"],
    )
    assert.deepEqual(problems, [])
  })

  test("a refused repository profile does not let its name lead to the user one", async () => {
    put("user", minimal("shop"))
    put("repo", minimal("shop", "port = 0\n"))
    const { value, resolved, problems } = await store.list()
    assert.deepEqual(resolved, [])
    assert.equal(findByName(value, "shop"), null)
    assert.equal(problems.length, 1)
  })
})

describe("validation of the files", () => {
  // Each text is added to a valid profile whose header is on line 1 and that has 4 lines.
  const cases: [added: string, line: number, key: string, reason: RegExp][] = [
    ['password = "hunter2"', 5, "profiles.shop.password", /never kept in a file/],
    ['PGPASSWORD = "hunter2"', 5, "profiles.shop.PGPASSWORD", /never kept in a file/],
    ["[profiles]\npassword = 'hunter2'", 6, "profiles.password", /never kept in a file/],
    ["port = 0", 5, "profiles.shop.port", /whole number from 1 to 65535/],
    ["port = 65536", 5, "profiles.shop.port", /whole number from 1 to 65535/],
    ["port = 1.5", 5, "profiles.shop.port", /whole number from 1 to 65535/],
    ['port = "5432"', 5, "profiles.shop.port", /without quotes/],
    ['read_only = "true"', 5, "profiles.shop.read_only", /true or false/],
    ['sslmode = "allow"', 5, "profiles.shop.sslmode", /one of disable, prefer, require/],
    ["sslmode = true", 5, "profiles.shop.sslmode", /in quotes/],
    ['sslrootcert = ""', 5, "profiles.shop.sslrootcert", /not empty/],
    [
      'sslrootcert = "system"\nsslmode = "require"',
      6,
      "profiles.shop.sslmode",
      /must be "verify-full"/,
    ],
    ["read_olny = true", 5, "profiles.shop.read_olny", /not a key of a profile.*read_only/],
    ["[profiles.shop.more]", 5, "profiles.shop.more", /not a key of a profile/],
    ["[profile.typo]", 5, "profile", /under \[profiles\.<name>\]/],
    ["[profiles]\nother = 3", 6, "profiles.other", /must be a table/],
    ['[profiles."a/b"]\nhost="h"\nuser="u"\ndatabase="d"', 5, 'profiles."a/b"', /without a slash/],
    ['[profiles." a"]\nhost="h"\nuser="u"\ndatabase="d"', 5, 'profiles." a"', /without spaces/],
  ]
  for (const [added, line, key, reason] of cases) {
    test(`refuses ${added.replaceAll("\n", " ")}`, async () => {
      put("repo", `${minimal("shop")}${added}\n`)
      const { problems } = await store.list()
      assert.equal(problems.length, 1)
      const [problem] = problems
      assert.equal(problem?.file, fileOf("repo"))
      assert.equal(problem?.line, line)
      assert.equal(problem?.key, key)
      assert.ok(problem?.message.startsWith(`${fileOf("repo")}:${line}: ${key} `), problem?.message)
      assert.match(problem?.message ?? "", reason)
      assert.doesNotMatch(JSON.stringify(problems), /hunter2/)
    })
  }

  const hosts: [host: string, isValid: boolean][] = [
    ["db.example.com", true],
    ["10.0.0.1", true],
    ["fe80::1%en0", true],
    ["/var/run/postgresql", true],
    ["", false],
    ["a,b", false],
    ["db:5432", false],
    ["[::1]", false],
    ["postgres://ada:hunter2@db/shop", false],
    ["ada:hunter2@db", false],
    ["a\\u0000b", false],
  ]
  for (const [host, isValid] of hosts) {
    test(`${isValid ? "accepts" : "refuses"} the host "${host}"`, async () => {
      put("user", `[profiles.a]\nhost = "${host}"\ndatabase = "d"\nuser = "u"\n`)
      const { value, problems } = await store.list()
      assert.equal(value.length, isValid ? 1 : 0)
      assert.deepEqual(
        problems.map(({ key, line }) => [key, line]),
        isValid ? [] : [["profiles.a.host", 2]],
      )
      assert.doesNotMatch(JSON.stringify(problems), /hunter2/)
    })
  }

  test("points to the profile when a key is missing, and reports every problem", async () => {
    put("user", `\n[profiles.a]\nport = -1\n\n${minimal("b")}`)
    const { value, problems } = await store.list()
    assert.deepEqual(
      problems.map(({ key, line }) => [key, line]),
      [
        ["profiles.a.host", 2],
        ["profiles.a.database", 2],
        ["profiles.a.user", 2],
        ["profiles.a.port", 3],
      ],
    )
    assert.deepEqual(
      value.map(({ name }) => name),
      ["b"],
    )
  })

  test("reports a syntax error with its line, and still reads the other scope", async () => {
    put("repo", "[profiles.shop\n")
    put("user", minimal("mine"))
    const { value, problems } = await store.list()
    assert.equal(problems[0]?.line, 1)
    assert.match(problems[0]?.message ?? "", /profiles\.toml:1:15: Expected \]/)
    assert.equal(value.length, 1)
  })

  for (const line of [
    "password = hunter2",
    "x = { 'pwd' = hunter2 }",
    "passwd=1234567890123456789",
  ]) {
    test(`does not show the password of a syntax error in ${line}`, async () => {
      put("repo", minimal("shop", line))
      const { problems } = await store.list()
      assert.equal(problems.length, 1)
      assert.equal(problems[0]?.line, 5)
      assert.match(problems[0]?.message ?? "", /never kept in a file/)
      assert.doesNotMatch(JSON.stringify(problems), /hunter2|123456/)
      await assert.rejects(store.save(shop), (error: Error) => {
        assert.match(error.message, /never kept in a file/)
        assert.doesNotMatch(String(error.stack), /hunter2|123456/)
        return true
      })
    })
  }

  test("reports a file that cannot be read", async () => {
    mkdirSync(fileOf("user"), { recursive: true })
    const { problems } = await store.list()
    assert.match(problems[0]?.message ?? "", /^Could not read .*profiles\.toml: /)
  })

  test("refuses a file in another encoding instead of damaging it", async () => {
    const latin1 = Buffer.from(`# caf\u00e9\n${minimal("other")}`, "latin1")
    put("repo", latin1)
    assert.match((await store.list()).problems[0]?.message ?? "", /is not UTF-8 text/)
    await assert.rejects(store.save(shop), /is not UTF-8 text/)
    assert.deepEqual(readFileSync(fileOf("repo")), latin1)
  })
})

describe("save", () => {
  test("creates the file of the chosen scope only", async () => {
    await store.save(shop)
    assert.equal(
      read("repo"),
      `[profiles.shop]
host = "localhost"
port = 5432
database = "shop"
user = "postgres"
sslmode = "prefer"
read_only = false
`,
    )
    assert.equal(existsSync(fileOf("user")), false)
    assert.deepEqual((await store.list()).value, [shop])
  })

  test("writes user profiles for their owner only", {
    skip: process.platform === "win32",
  }, async () => {
    await store.save({ ...shop, scope: "user" })
    assert.equal(statSync(fileOf("user")).mode & 0o777, 0o600)
  })

  test("drops the password from the file and returns it", async () => {
    const saved = await store.save({ ...shop, password: "hunter2" })
    assert.deepEqual(saved, { profile: shop, password: "hunter2" })
    assert.doesNotMatch(read("repo"), /password|hunter2/i)
    assert.equal((await store.save(shop)).password, null)
    assert.equal((await store.save({ ...shop, password: "" })).password, null)
  })

  test("replaces a refused password that was in the file", async () => {
    put("repo", minimal("shop", 'password = "hunter2"\n'))
    await store.save(shop)
    assert.equal(read("repo"), minimal("shop"))
  })

  test("changes only the values that differ", async () => {
    put("repo", handWritten)
    const profile = (await store.list()).value.find(({ name }) => name === "shop")
    assert.ok(profile)
    await store.save(profile)
    assert.equal(read("repo"), handWritten)
    await store.save({ ...profile, port: 6543 })
    assert.equal(read("repo"), handWritten.replace("5432 ", "6543 "))
  })

  test("keeps a relative certificate path as it is written", async () => {
    const text = minimal("shop", 'sslrootcert = "ca.pem"\n')
    put("repo", text)
    const [profile] = (await store.list()).value
    assert.ok(profile)
    await store.save({ ...profile, database: "other" })
    assert.equal(read("repo"), text.replace('database = "shop"', 'database = "other"'))
    await store.save({ ...profile, sslRootCert: null })
    assert.equal(read("repo"), minimal("shop"))
  })

  test("keeps the system authorities of the file while the mode allows them", async () => {
    const text = minimal("shop", 'sslrootcert = "system"\n')
    put("repo", text)
    const [profile] = (await store.list()).value
    assert.ok(profile)
    await store.save(profile)
    assert.equal(read("repo"), text)
    await store.save({ ...profile, port: 6543 })
    assert.equal(read("repo"), `${text}port = 6543\n`)
    await store.save({ ...profile, sslMode: "require" })
    assert.equal(
      read("repo"),
      minimal("shop", 'sslmode = "require"\n').replace("sslmode", "port = 5432\nsslmode"),
    )
    assert.equal((await store.list()).value[0]?.sslMode, "require")
  })

  test("removes the system authorities when the profile no longer asks for them", async () => {
    put("repo", minimal("shop", 'sslrootcert = "system"\n'))
    const [profile] = (await store.list()).value
    assert.ok(profile)
    const saved = await store.save({ ...profile, sslRootCert: null })
    assert.equal(read("repo"), minimal("shop", 'sslmode = "verify-full"\n'))
    assert.equal(saved.profile.sslRootCert, null)
  })

  test("tells a file named system from the system authorities", async () => {
    const text = minimal("shop", 'sslrootcert = "./system"\n')
    put("repo", text)
    const [profile] = (await store.list()).value
    assert.ok(profile)
    assert.equal(profile.sslRootCert, join(directories.repo, "system"))
    await store.save(profile)
    assert.equal(read("repo"), text)
  })

  test("refuses values that could not be read back, and writes nothing", async () => {
    await assert.rejects(store.save({ ...shop, port: 0, user: "" }), (error: Error) => {
      assert.match(error.message, /profiles\.shop\.user must be text/)
      assert.match(error.message, /profiles\.shop\.port must be a whole number/)
      return true
    })
    for (const name of ["", " a", "a/b", "a\nb", "__proto__"]) {
      await assert.rejects(store.save({ ...shop, name }), /is not a valid name/)
    }
    assert.equal(existsSync(directories.repo), false)
  })

  test("accepts names that objects already have", async () => {
    await store.save({ ...shop, name: "constructor" })
    await store.save({ ...shop, name: "toString" })
    const { value, problems } = await store.list()
    assert.deepEqual(problems, [])
    assert.deepEqual(
      value.map(({ name }) => name),
      ["constructor", "toString"],
    )
  })

  test("says what to do in the home directory, which has no repository scope", async () => {
    const outside = createProfileStore({ user: directories.user, repo: null })
    await assert.rejects(outside.save(shop), /no repository in the home directory. Save/)
  })
})

describe("create", () => {
  test("adds the profile, and creates the directory and the file when they are missing", async () => {
    assert.equal(existsSync(directories.repo), false)
    const saved = await store.create({ ...shop, password: "hunter2" })
    assert.deepEqual(saved, { profile: shop, password: "hunter2" })
    assert.doesNotMatch(read("repo"), /hunter2/)
    assert.deepEqual((await store.list()).value, [shop])
    assert.equal(existsSync(fileOf("user")), false)
  })

  test("refuses a name taken in the same scope, also by a refused profile", async () => {
    const refused = "[profiles.shop]\nhost = 1\n"
    put("repo", refused)
    await assert.rejects(store.create(shop), /already has a profile named shop\. Choose another/)
    assert.equal(read("repo"), refused)
    await store.create({ ...shop, scope: "user" })
    await assert.rejects(store.create({ ...shop, scope: "user" }), /already has a profile/)
  })
})

describe("rename", () => {
  test("changes the name and nothing else", async () => {
    put("repo", handWritten)
    await store.rename({ scope: "repo", name: "shop" }, "my shop")
    assert.equal(read("repo"), handWritten.replace("[profiles.shop]", '[profiles."my shop"]'))
  })

  test("refuses a missing profile, a name that is taken and a bad name", async () => {
    put("repo", handWritten)
    put("user", minimal("mine"))
    const ref = { scope: "repo", name: "shop" } as const
    await assert.rejects(store.rename({ ...ref, name: "nope" }, "a"), /has no profiles\.nope/)
    await assert.rejects(
      store.rename({ scope: "user", name: "shop" }, "a"),
      /has no profiles\.shop/,
    )
    await assert.rejects(store.rename(ref, "replica"), /already has profiles\.replica/)
    await assert.rejects(store.rename(ref, "a/b"), /is not a valid name/)
    assert.equal(read("repo"), handWritten)
    // The same name in the other scope is allowed: it shadows.
    await store.rename(ref, "mine")
    assert.equal((await store.list()).resolved[0]?.shadowed?.scope, "user")
  })
})

describe("remove", () => {
  test("removes the profile from its scope only", async () => {
    put("user", handWritten)
    put("repo", handWritten)
    await store.remove({ scope: "repo", name: "shop" })
    assert.equal(read("repo"), `# Shared by the team. Ask before changing.\n\n${replica}`)
    assert.equal(read("user"), handWritten)
  })

  test("does nothing when the profile or the file does not exist", async () => {
    await store.remove({ scope: "user", name: "shop" })
    assert.equal(existsSync(directories.user), false)
    put("user", handWritten)
    await store.remove({ scope: "user", name: "nope" })
    await store.remove({ scope: "user", name: "constructor" })
    assert.equal(read("user"), handWritten)
  })

  test("can remove a refused profile, and the last one", async () => {
    put("user", minimal("shop", "port = 0\n"))
    await store.remove({ scope: "user", name: "shop" })
    assert.equal(read("user"), "")
    assert.deepEqual((await store.list()).problems, [])
  })
})

test("a round trip of every operation leaves the other profiles byte-identical", async () => {
  // Windows line ends and a byte order mark, as some editors write them.
  const mark = "\uFEFF"
  for (const text of [handWritten, mark + handWritten.replaceAll("\n", "\r\n")]) {
    put("repo", text)
    const other = text.includes("\r\n") ? replica.replaceAll("\n", "\r\n") : replica
    const check = () => assert.ok(read("repo").includes(other), read("repo"))
    await store.save({ ...shop, name: "new", port: 1, password: "hunter2" })
    check()
    await store.save({
      ...shop,
      name: "new",
      host: "db",
      sslRootCert: "system",
      sslMode: "verify-full",
    })
    check()
    await store.rename({ scope: "repo", name: "new" }, "newer")
    check()
    await store.save({ ...shop, user: "ada", readOnly: true })
    check()
    await store.remove({ scope: "repo", name: "newer" })
    check()
    await store.save(shop)
    await store.remove({ scope: "repo", name: "shop" })
    check()
    assert.deepEqual(
      (await store.list()).value.map(({ name }) => name),
      ["replica"],
    )
  }
})

test("can serve as the profiles of ConfigService", async () => {
  const profiles: ScopedStore<Profile> = {
    ...store,
    save: async (profile) => {
      await store.save(profile)
    },
  }
  await profiles.save(shop)
  assert.deepEqual((await profiles.list()).value, [shop])
})

test("a changed file ends with one line break, and one that is not changed stays", async () => {
  for (const [end, lineBreak] of [
    ["", "\n"],
    ["\n", "\n"],
    ["\n\n\n", "\n"],
    ["\r\n\r\n", "\r\n"],
  ] as const) {
    const lines = [
      "[profiles.shop]",
      'host = "localhost"',
      'database = "shop"',
      'user = "postgres"',
    ]
    const text = lines.join(lineBreak)
    put("repo", text + end)
    await store.save(shop)
    assert.equal(read("repo"), text + end)
    await store.save({ ...shop, user: "ada" })
    assert.equal(read("repo"), text.replace("postgres", "ada") + lineBreak)
    put("repo", text + end)
    await store.rename(shop, "store")
    assert.equal(read("repo"), text.replace("profiles.shop", "profiles.store") + lineBreak)
    put("repo", text + end)
    await store.create({ ...shop, name: "other" })
    assert.match(read("repo"), /read_only = false\r?\n$/)
    await store.remove({ scope: "repo", name: "other" })
    assert.equal(read("repo"), text + lineBreak)
  }
})
