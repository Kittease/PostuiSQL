// What `engine` does in `profiles.toml`. The rest is in `profiles.test.ts`.
import assert from "node:assert/strict"
import {
  cpSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type TestContext, test } from "node:test"
import { fileURLToPath } from "node:url"
import { inventedProfile } from "../core/fakes/index.ts"
import type { Engine, Profile } from "../core/index.ts"
import { engines } from "../engines/index.ts"
import { postgresqlEngine } from "../engines/postgresql/postgresql.engine.ts"
import { createProfileStore } from "./profiles.ts"

const invented: Engine = { ...postgresqlEngine, id: "invented", profile: inventedProfile }

/** Opens the profiles of a repository whose file has that text. */
function open(t: TestContext, text: string, known: readonly Engine[] = engines) {
  const root = mkdtempSync(join(tmpdir(), "postuisql-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const directories = { user: join(root, "home"), repo: join(root, "repo") }
  mkdirSync(directories.repo)
  const file = join(directories.repo, "profiles.toml")
  writeFileSync(file, text)
  return {
    store: createProfileStore(directories, known),
    file,
    read: () => readFileSync(file, "utf8"),
  }
}

const shop = `[profiles.shop]
host = "localhost"
database = "shop"
user = "ada"
`
const other = shop.replace("shop]", "other]")

test("every profiles.toml of the tests loads, and is saved without a change", async (t) => {
  const fixtures = fileURLToPath(new URL("../../test/fixtures", import.meta.url))
  // `dot` directories are only found when they are named.
  const files = globSync("**/.postuisql/profiles.toml", { cwd: fixtures })
  assert.ok(files.length > 0)
  for (const path of files) {
    const { store, file, read } = open(t, "")
    cpSync(join(fixtures, path), file)
    const before = read()
    const { value, problems } = await store.list()
    // One of them has a typo on purpose, for the smoke test.
    const mistakes = problems.map(({ key }) => key)
    assert.deepEqual(mistakes, before.includes("read_onyl") ? ["profiles.typo.read_onyl"] : [])
    assert.ok(value.length > 0, path)
    for (const profile of value) {
      assert.equal("engine" in profile, false)
      await store.save(profile)
    }
    assert.equal(read(), before, path)
  }
})

test("another engine refuses that profile only, with the file and the line", async (t) => {
  const refused = `${other}engine = "oracle"\npath = "a.db"\nport = "none"\n`
  const { store, file } = open(t, `${shop}\n${refused}`)
  const { value, problems } = await store.list()
  assert.deepEqual(
    value.map(({ name }) => name),
    ["shop"],
  )
  // The other keys are those of an engine that this version does not know: nothing is said of them.
  assert.deepEqual(problems, [
    {
      file,
      line: 10,
      key: "profiles.other.engine",
      message: `${file}:10: profiles.other.engine is not an engine that this version of PostuiSQL knows. Use one of these: mariadb, mysql, postgresql, sqlite.`,
    },
  ])
})

test("a password is refused in a profile of any engine, and never shown", async (t) => {
  const { store } = open(t, `${shop}engine = "hunter2"\npassword = "hunter2"\n`)
  const { value, problems } = await store.list()
  assert.deepEqual(value, [])
  assert.deepEqual(
    problems.map(({ key }) => key),
    ["profiles.shop.engine", "profiles.shop.password"],
  )
  assert.doesNotMatch(JSON.stringify(problems), /hunter2/)
})

test("an engine that is not a text in quotes is refused", async (t) => {
  for (const written of ["5", '""', "true"]) {
    const { store } = open(t, `${shop}engine = ${written}\n`)
    const { value, problems } = await store.list()
    assert.deepEqual(value, [])
    assert.equal(problems.length, 1)
    assert.match(problems[0]?.message ?? "", /:5: profiles\.shop\.engine must be text in quotes/)
  }
})

test("the name of PostgreSQL is accepted, kept in the file and absent in memory", async (t) => {
  const written = `${shop}engine = "postgresql" # ours\n`
  const { store, read } = open(t, written)
  const { value, problems } = await store.list()
  assert.deepEqual(problems, [])
  const [profile] = value
  assert.ok(profile !== undefined)
  assert.equal("engine" in profile, false)
  await store.save(profile)
  assert.equal(read(), written)
})

test("the engine is never written for a new profile of PostgreSQL", async (t) => {
  const { store, read } = open(t, shop)
  const [profile] = (await store.list()).value
  assert.ok(profile !== undefined)
  await store.create({ ...profile, name: "new" })
  assert.doesNotMatch(read(), /engine/)
})

test("a profile follows the rules of its engine: its port, its keys and its name", async (t) => {
  // The order of the engines means nothing.
  const { store, read } = open(t, `${shop}\n${other}engine = "invented"\n`, [
    invented,
    postgresqlEngine,
  ])
  const { value, problems } = await store.list()
  assert.deepEqual(problems, [])
  assert.deepEqual(
    value.map(({ name, port, engine }) => [name, port, engine]),
    [
      ["shop", 5432, undefined],
      ["other", 1234, "invented"],
    ],
  )
  const before = read()
  const [, profile] = value
  assert.ok(profile !== undefined)
  await store.save(profile)
  assert.equal(read(), before)

  // This engine has no encryption to choose.
  const created: Profile = { ...profile, name: "new", sslRootCert: "system" }
  await store.create(created)
  const text = read().slice(before.length).trim()
  assert.match(text, /^\[profiles\.new\]\nengine = "invented"\nhost = /)
  assert.doesNotMatch(text, /ssl/)
  await store.rename({ scope: "repo", name: "new" }, "renamed")
  assert.equal((await store.list()).value.at(-1)?.engine, "invented")
})

test("a key that the engine does not have is refused with those it has", async (t) => {
  const { store } = open(t, `${other}engine = "invented"\nsslmode = "require"\n`, [
    postgresqlEngine,
    invented,
  ])
  const { value, problems } = await store.list()
  assert.deepEqual(value, [])
  assert.match(
    problems[0]?.message ?? "",
    /:6: profiles\.other\.sslmode is not a key of a profile\. Use host, port, database, user, read_only\.$/,
  )
})

test("saving a profile of PostgreSQL over one of another engine takes its engine away", async (t) => {
  const { store, read } = open(t, `${shop}engine = "mysql"\n`)
  await store.save({
    scope: "repo",
    name: "shop",
    host: "localhost",
    port: 5432,
    database: "shop",
    user: "ada",
    sslMode: "prefer",
    sslRootCert: null,
    readOnly: false,
  })
  assert.equal(read(), shop)
  assert.equal((await store.list()).value.length, 1)
})

const consent = "allow_cleartext_password"

test("the consent to send a password as it is stays with its profile", async (t) => {
  const text = `${shop}engine = "mysql"\n${consent} = true # ours\n`
  const { store, read } = open(t, text)
  const [profile] = (await store.list()).value
  assert.equal(profile?.allowCleartextPassword, true)
  assert.equal(profile?.port, 3306)
  assert.ok(profile !== undefined)
  await store.save(profile)
  assert.equal(read(), text)
  await store.rename({ scope: "repo", name: "shop" }, "crm")
  assert.equal((await store.list()).value[0]?.allowCleartextPassword, true)
  // Taken back: the line stays, and says so.
  const { allowCleartextPassword: _, ...without } = profile
  await store.save({ ...without, name: "crm" })
  assert.match(read(), /allow_cleartext_password = false # ours/)
  assert.equal("allowCleartextPassword" in ((await store.list()).value[0] ?? {}), false)
})

test("the consent is only written where it was given", async (t) => {
  const { store, read } = open(t, "")
  const mysql: Profile = {
    scope: "repo",
    name: "shop",
    host: "localhost",
    port: 3306,
    database: "shop",
    user: "ada",
    sslMode: "prefer",
    sslRootCert: null,
    readOnly: false,
    engine: "mysql",
  }
  await store.save(mysql)
  assert.doesNotMatch(read(), new RegExp(consent))
  assert.match(read(), /engine = "mysql"/)
  await store.save({ ...mysql, allowCleartextPassword: true })
  assert.match(read(), /^allow_cleartext_password = true$/m)
})

test("the consent has to be true or false, and is no key of PostgreSQL", async (t) => {
  for (const [text, message] of [
    [`${shop}engine = "mariadb"\n${consent} = "yes"\n`, /allow_cleartext_password must be true or/],
    [`${shop}${consent} = true\n`, /allow_cleartext_password is not a key of a profile/],
  ] as const) {
    const { value, problems } = await open(t, text).store.list()
    assert.match(problems.map((problem) => problem.message).join(), message)
    assert.ok(value.every((profile) => profile.allowCleartextPassword !== true))
  }
})

test("channel_binding stays with its profile, and is only written where it was chosen", async (t) => {
  const text = `${shop}channel_binding = "require" # ours\n`
  const { store, read } = open(t, text)
  const [profile] = (await store.list()).value
  assert.equal(profile?.channelBinding, "require")
  assert.ok(profile !== undefined)
  await store.save(profile)
  assert.equal(read(), text)
  await store.rename({ scope: "repo", name: "shop" }, "crm")
  assert.equal((await store.list()).value[0]?.channelBinding, "require")
  // Taken back: the line stays, and says so.
  const { channelBinding: _, ...without } = profile
  await store.save({ ...without, name: "crm" })
  assert.match(read(), /channel_binding = "prefer" # ours/)

  const other = open(t, shop)
  const [plain] = (await other.store.list()).value
  assert.ok(plain !== undefined && !("channelBinding" in plain))
  await other.store.save(plain)
  assert.equal(other.read(), shop)
  await other.store.save({ ...plain, channelBinding: "disable" })
  assert.match(other.read(), /^channel_binding = "disable"$/m)
})

test("channel_binding has to be a mode, and is a key of PostgreSQL only", async (t) => {
  for (const [text, message] of [
    [`${shop}channel_binding = "on"\n`, /channel_binding must be one of prefer, require, disable/],
    [`${shop}channel_binding = true\n`, /channel_binding must be one of prefer, require, disable/],
    [
      `${shop}engine = "mysql"\nchannel_binding = "require"\n`,
      /channel_binding is not a key of a profile/,
    ],
    [
      `${shop}engine = "mariadb"\nchannel_binding = "require"\n`,
      /channel_binding is not a key of a profile/,
    ],
    [
      '[profiles.notes]\nengine = "sqlite"\npath = "a.db"\nchannel_binding = "require"\n',
      /channel_binding is not a key of a profile/,
    ],
  ] as const) {
    const { value, problems } = await open(t, text).store.list()
    assert.match(problems.map((problem) => problem.message).join(), message)
    assert.deepEqual(value, [])
  }
})

test("a profile of an engine that this version does not know is not written", async (t) => {
  const { store, read } = open(t, shop)
  const [profile] = (await store.list()).value
  assert.ok(profile !== undefined)
  await assert.rejects(
    store.save({ ...profile, engine: "oracle" }),
    /shop\.engine is not an engine/,
  )
  assert.equal(read(), shop)
})
