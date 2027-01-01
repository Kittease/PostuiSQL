// What `ssh` does in `profiles.toml`. The rest is in `profiles.test.ts`.
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type TestContext, test } from "node:test"
import { createConfigService, createProfileStore } from "./testing.ts"

/** Opens the profiles of a repository whose file has that text. */
function open(t: TestContext, text: string) {
  const root = mkdtempSync(join(tmpdir(), "postuisql-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const directories = { user: join(root, "home"), repo: join(root, "repo") }
  mkdirSync(directories.repo)
  const file = join(directories.repo, "profiles.toml")
  writeFileSync(file, text)
  return { directories, file, read: () => readFileSync(file, "utf8") }
}

const place = `host = "db.internal"
database = "shop"
user = "ada"
`
const shop = `[profiles.shop]\n${place}`

for (const engine of ["postgresql", "mysql", "mariadb"]) {
  test(`a profile of ${engine} keeps its SSH server, and its file is saved unchanged`, async (t) => {
    const text = `# Behind the bastion.\n${shop}ssh = 'ada@bastion:2222' # ours\nengine = "${engine}"\n`
    const { directories, read } = open(t, text)
    // The service, which copies what it is given before it saves it.
    const { profiles } = createConfigService(directories)
    const { value, problems } = await profiles.list()
    assert.deepEqual(problems, [])
    const [profile] = value
    assert.ok(profile !== undefined)
    assert.equal(profile.ssh, "ada@bastion:2222")
    await profiles.save(profile)
    assert.equal(read(), text)
    await profiles.create({ ...profile, scope: "user" })
    await profiles.rename({ scope: "repo", name: "shop" }, "crm")
    const after = (await profiles.list()).value
    assert.deepEqual(
      after.map(({ scope, name, ssh }) => [scope, name, ssh]),
      [
        ["repo", "crm", "ada@bastion:2222"],
        ["user", "shop", "ada@bastion:2222"],
      ],
    )
  })
}

test("the SSH server is changed, added and removed without touching the other lines", async (t) => {
  const { directories, read } = open(t, `${shop}ssh = "bastion" # ours\nread_only = true\n`)
  const store = createProfileStore(directories)
  const [profile] = (await store.list()).value
  assert.ok(profile !== undefined)
  await store.save({ ...profile, ssh: "[2001:db8::1]:22" })
  assert.equal(read(), `${shop}ssh = "[2001:db8::1]:22" # ours\nread_only = true\n`)
  const { ssh: _, ...without } = profile
  await store.save(without)
  assert.equal(read(), `${shop}read_only = true\n`)
  assert.equal("ssh" in ((await store.list()).value[0] ?? {}), false)
  await store.save(profile)
  assert.match(read(), /^ssh = "bastion"$/m)
})

test("a file without the key is saved byte for byte as before", async (t) => {
  const { directories, read } = open(t, shop)
  const { profiles } = createConfigService(directories)
  const [profile] = (await profiles.list()).value
  assert.ok(profile !== undefined)
  assert.equal("ssh" in profile, false)
  await profiles.save(profile)
  assert.equal(read(), shop)
})

const wrongServer =
  "must be an SSH server, such as bastion, ada@bastion, bastion:2222 or ada@[2001:db8::1]:2222. Put its other settings in ~/.ssh/config."
const wrongText = "must be text in quotes, not empty and without control characters."
const wrongHost =
  "must be a name made of letters, digits, dots, hyphens and underscores, or an IP address, when the profile has ssh."
const socket =
  "cannot be used with a host that is a path, because a Unix socket is on this machine. Write the host as the SSH server sees it, such as localhost, or remove ssh."

for (const [what, lines, line, key, rule] of [
  ["an option of ssh", `${place}ssh = "-oProxyCommand=id"\n`, 5, "ssh", wrongServer],
  ["a command", `${place}ssh = "bastion;id"\n`, 5, "ssh", wrongServer],
  ["a port that is none", `${place}ssh = "bastion:65536"\n`, 5, "ssh", wrongServer],
  ["an empty text", `${place}ssh = ""\n`, 5, "ssh", wrongText],
  ["a line break", `${place}ssh = "bastion\\n"\n`, 5, "ssh", wrongText],
  ["what is not a text", `${place}ssh = true\n`, 5, "ssh", wrongText],
  ["a socket", `ssh = "bastion"\n${place.replace("db.internal", "/tmp")}`, 2, "ssh", socket],
  [
    "a host that ssh could take for a command",
    `ssh = "bastion"\n${place.replace("db.internal", "$(id)")}`,
    3,
    "host",
    wrongHost,
  ],
  [
    "a host that ssh could take for an option",
    `ssh = "bastion"\n${place.replace("db.internal", "-v")}engine = "mysql"\n`,
    3,
    "host",
    wrongHost,
  ],
  [
    "a file",
    'engine = "sqlite"\npath = "a.db"\nssh = "bastion"\n',
    4,
    "ssh",
    "has no use here, because a SQLite file is opened on this machine. Run postuisql on the server that has the file, or copy it.",
  ],
] as const) {
  test(`ssh is refused with ${what}, by its file, line and key`, async (t) => {
    const other = shop.replace("shop]", "other]")
    const { directories, file } = open(t, `[profiles.shop]\n${lines}\n${other}`)
    const { value, problems } = await createProfileStore(directories).list()
    // The others still load.
    assert.deepEqual(
      value.map(({ name }) => name),
      ["other"],
    )
    const path = `profiles.shop.${key}`
    assert.deepEqual(problems, [
      { file, line, key: path, message: `${file}:${line}: ${path} ${rule}` },
    ])
  })
}

test("a host that is refused without ssh is only refused once with it", async (t) => {
  const text = `[profiles.shop]\n${place.replace("db.internal", "a b")}ssh = "bastion"\n`
  const { problems } = await createProfileStore(open(t, text).directories).list()
  assert.deepEqual(
    problems.map(({ key }) => key),
    ["profiles.shop.host"],
  )
})

test("a profile that cannot have that SSH server is not written", async (t) => {
  const { directories, read } = open(t, shop)
  const store = createProfileStore(directories)
  const [profile] = (await store.list()).value
  assert.ok(profile !== undefined)
  await assert.rejects(store.save({ ...profile, ssh: "a b" }), /shop\.ssh must be an SSH server/)
  await assert.rejects(store.save({ ...profile, host: "/tmp", ssh: "bastion" }), /a Unix socket/)
  assert.equal(read(), shop)
})
