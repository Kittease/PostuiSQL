// The profiles whose database is a file: what `path` means, and how it is written.
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { type TestContext, test } from "node:test"
import { fileProfile, type Scope } from "../core/index.ts"
import { engines } from "../engines/index.ts"
import { createProfileStore } from "./profiles.ts"

const name = "my notes é 漢 #1 50%.db"

/** Opens the profiles of a repository whose file has that text. */
function open(t: TestContext, text: string) {
  const root = mkdtempSync(join(tmpdir(), "postuisql-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, "shop", ".postuisql")
  const user = join(root, "home", ".postuisql")
  mkdirSync(repo, { recursive: true })
  const file = join(repo, "profiles.toml")
  writeFileSync(file, text)
  return {
    root,
    user,
    store: createProfileStore({ user, repo }, engines),
    read: () => readFileSync(file, "utf8"),
    readUser: () => readFileSync(join(user, "profiles.toml"), "utf8"),
  }
}

const sqlite = (path: string, rest = "") =>
  `[profiles.notes]\nengine = "sqlite"\npath = ${path}\n${rest}`

test("a relative path starts from .postuisql/, whatever is in its name", async (t) => {
  const { root, store, read } = open(t, sqlite(`"../data/${name}" # ours`, "\nread_only = true\n"))
  const before = read()
  const { value, problems } = await store.list()
  assert.deepEqual(problems, [])
  assert.deepEqual(value, [
    {
      scope: "repo",
      name: "notes",
      host: "",
      port: 0,
      database: join(root, "shop", "data", name),
      user: "",
      sslMode: "disable",
      sslRootCert: null,
      readOnly: true,
      engine: "sqlite",
    },
  ])
  const [profile] = value
  assert.ok(profile)
  await store.save(profile)
  assert.equal(read(), before)
})

test("a whole path and one of the home directory are kept as they are written", async (t) => {
  const whole = resolve("/data/notes.db").replaceAll("\\", "\\\\")
  for (const path of [`"${whole}"`, '"~/notes.db"', "'~/notes.db'"]) {
    const { store, read } = open(t, sqlite(path))
    const before = read()
    const { value, problems } = await store.list()
    assert.deepEqual(problems, [])
    const [profile] = value
    assert.ok(profile)
    await store.save(profile)
    assert.equal(read(), before)
  }
})

test("a file of the repository is written from .postuisql/, and any other whole", async (t) => {
  const { root, store, read, readUser } = open(t, "")
  const create = (scope: Scope, called: string, path: string) =>
    store.create(fileProfile({ scope, name: called }, "sqlite", path, false))
  await create("repo", "inside", join(root, "shop", "data", name))
  await create("repo", "outside", join(root, "other.db"))
  await create("user", "mine", join(root, "shop", "a.db"))
  const quoted = (path: string) => JSON.stringify(path)
  assert.equal(
    read().trim(),
    `[profiles.inside]
engine = "sqlite"
path = "../data/${name}"
read_only = false

[profiles.outside]
engine = "sqlite"
path = ${quoted(join(root, "other.db"))}
read_only = false`,
  )
  // Nobody else reads it, and the home directory does not follow the repository.
  assert.match(readUser(), /^path = .*a\.db"$/m)
  assert.ok(readUser().includes(quoted(join(root, "shop", "a.db"))))
  const { value, problems } = await store.list()
  assert.deepEqual(problems, [])
  assert.deepEqual(
    value.map(({ database }) => database),
    [join(root, "shop", "data", name), join(root, "other.db"), join(root, "shop", "a.db")],
  )
})

test("a file of a repository that is opened through a link is one of the repository", async (t) => {
  const { root, user, read } = open(t, "")
  symlinkSync(join(root, "shop"), join(root, "link"), "junction")
  const repo = join(root, "link", ".postuisql")
  const store = createProfileStore({ user, repo }, engines)
  const ref = { scope: "repo", name: "inside" } as const
  // `data` does not exist yet.
  await store.create(fileProfile(ref, "sqlite", join(root, "shop", "data", name), false))
  assert.match(read(), /^path = "\.\.\/data\/my notes é 漢 #1 50%\.db"$/m)
  const [profile] = (await store.list()).value
  assert.equal(profile?.database, join(root, "link", "data", name))
})

test("each engine refuses the keys of the other, with the line", async (t) => {
  const server = 'host = "localhost"\ndatabase = "shop"\nuser = "ada"\n'
  for (const [text, key, line] of [
    [`[profiles.a]\n${server}path = "a.db"\n`, "path", 5],
    [sqlite('"a.db"', 'host = "localhost"\n'), "host", 4],
    [sqlite('"a.db"', 'sslmode = "require"\n'), "sslmode", 4],
  ] as const) {
    const { store } = open(t, text)
    const { value, problems } = await store.list()
    assert.deepEqual(value, [])
    assert.equal(problems.length, 1)
    assert.match(problems[0]?.key ?? "", new RegExp(`\\.${key}$`))
    assert.equal(problems[0]?.line, line)
  }
})

test("a path that is missing, empty or no text is refused, and so is a password", async (t) => {
  for (const [text, key] of [
    ['[profiles.notes]\nengine = "sqlite"\n', "path"],
    [sqlite('""'), "path"],
    [sqlite("5"), "path"],
    [sqlite('"a.db"', 'password = "hunter2"\n'), "password"],
  ] as const) {
    const { store } = open(t, text)
    const { value, problems } = await store.list()
    assert.deepEqual(value, [], text)
    assert.ok(
      problems.some((problem) => problem.key?.endsWith(`.${key}`)),
      JSON.stringify(problems),
    )
    assert.doesNotMatch(JSON.stringify(problems), /hunter2/)
  }
})
