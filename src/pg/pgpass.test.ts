import assert from "node:assert/strict"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, test } from "node:test"
import type { System } from "./params.ts"
import { matchPgpass, type PgpassTarget, pgpassPath, readPgpass } from "./pgpass.ts"

const target: PgpassTarget = { host: "db", port: 5432, database: "shop", user: "ada" }

describe("pgpass lines", () => {
  const cases: [name: string, content: string, password: string | undefined, PgpassTarget?][] = [
    ["an exact match", "db:5432:shop:ada:pw", "pw"],
    ["wildcards in every field", "*:*:*:*:pw", "pw"],
    ["the first match", "db:5432:shop:bob:no\ndb:*:*:ada:first\ndb:5432:shop:ada:second", "first"],
    ["a wildcard before a precise line", "*:*:*:*:any\ndb:5432:shop:ada:precise", "any"],
    ["comments, blank lines and Windows line ends", "# db\r\n\r\ndb:5432:shop:ada:pw\r\n", "pw"],
    ["another host", "other:5432:shop:ada:pw", undefined],
    ["another port", "db:5433:shop:ada:pw", undefined],
    ["another database", "db:5432:shop2:ada:pw", undefined],
    ["another user", "db:5432:shop:ad:pw", undefined],
    ["a wildcard inside a field", "d*:5432:shop:ada:pw", undefined],
    ["a line with missing fields", "db:5432:shop:ada", undefined],
    ["escapes in the password", "*:*:*:*:a\\:b\\\\c", "a:b\\c"],
    ["a password that ends at a colon", "*:*:*:*:a:b", "a"],
    ["a backslash at the end of the password", "*:*:*:*:a\\", "a\\"],
    ["spaces in the password", "*:*:*:*: a b ", " a b "],
    ["an empty password, which hides later lines", "*:*:*:*:\n*:*:*:*:pw", undefined],
    ["an empty file", "", undefined],
    ["an escaped IPv6 host", "\\:\\:1:5432:shop:ada:pw", "pw", { ...target, host: "::1" }],
    ["an IPv6 host without escapes", "::1:5432:shop:ada:pw", "pw", { ...target, host: "::1" }],
    ["an escaped star as text", "\\*:*:*:*:pw", undefined],
    ["escapes in names", "*:*:a\\:b:c\\\\d:pw", "pw", { ...target, database: "a:b", user: "c\\d" }],
    ["localhost for a default socket", "localhost:*:*:*:pw", "pw", { ...target, host: "/tmp" }],
    ["the directory of another socket", "/run/pg:*:*:*:pw", "pw", { ...target, host: "/run/pg" }],
  ]
  for (const [name, content, password, wanted = target] of cases) {
    test(name, () => {
      assert.equal(matchPgpass(content, wanted)?.reveal(), password)
    })
  }
})

describe("pgpass lines behind an SSH server", () => {
  const through = (host: string): PgpassTarget => ({ ...target, host, ssh: "bastion" })

  const names = ["localhost", "LOCALHOST", "localhost.", "localhost.localdomain", "db.localhost"]
  const addresses = ["127.0.0.1", "127.1", "::1", "0:0:0:0:0:0:0:1", "::ffff:127.0.0.1"]
  for (const host of [...names, ...addresses, "ip6-localhost", "ip6-loopback"]) {
    test(`those for ${host} are of this machine, and are not used`, () => {
      const line = `${host.replaceAll(":", "\\:")}:5432:shop:ada:of this machine`
      assert.equal(matchPgpass(line, { ...target, host })?.reveal(), "of this machine")
      assert.equal(matchPgpass(line, through(host)), undefined)
      assert.equal(matchPgpass(`${line}\n*:*:*:ada:any`, through(host))?.reveal(), "any")
    })
  }

  test("those for another host are used", () => {
    for (const host of ["db", "db.internal", "10.0.0.1", "localhost-2", "mylocalhost", "::12"]) {
      const line = `${host.replaceAll(":", "\\:")}:5432:shop:ada:pw`
      assert.equal(matchPgpass(line, through(host))?.reveal(), "pw")
    }
  })
})

describe("pgpass location", () => {
  const unix: System = { platform: "linux", env: {}, homeDirectory: "/home/ada" }
  const windows: System = {
    platform: "win32",
    env: { APPDATA: "D:\\Data\\Roaming" },
    homeDirectory: "C:\\Users\\ada",
  }

  test("is in the home directory on Unix", () => {
    assert.equal(pgpassPath(unix), "/home/ada/.pgpass")
    assert.equal(pgpassPath({ ...unix, platform: "darwin" }), "/home/ada/.pgpass")
  })

  test("is in the application data on Windows", () => {
    assert.equal(pgpassPath(windows), "D:\\Data\\Roaming\\postgresql\\pgpass.conf")
    assert.equal(
      pgpassPath({ ...windows, env: {} }),
      "C:\\Users\\ada\\AppData\\Roaming\\postgresql\\pgpass.conf",
    )
  })

  test("is PGPASSFILE when it is set", () => {
    assert.equal(pgpassPath({ ...unix, env: { PGPASSFILE: "/etc/pw" } }), "/etc/pw")
    assert.equal(pgpassPath({ ...windows, env: { PGPASSFILE: "E:\\pw" } }), "E:\\pw")
    assert.equal(pgpassPath({ ...unix, env: { PGPASSFILE: "" } }), "/home/ada/.pgpass")
  })
})

describe("pgpass file", () => {
  const directory = mkdtempSync(join(tmpdir(), "postuisql-"))
  after(() => rmSync(directory, { recursive: true, force: true }))

  const at = (path: string, platform: NodeJS.Platform = "linux"): System => ({
    platform,
    env: { PGPASSFILE: path },
    homeDirectory: directory,
  })
  function file(name: string, mode: number): string {
    const path = join(directory, name)
    writeFileSync(path, "db:5432:shop:ada:hunter2\n")
    chmodSync(path, mode)
    return path
  }
  // Windows has no permission bits: Node reports every file as open to all.
  const unixOnly = { skip: process.platform === "win32" }

  test("gives the password when it is private", unixOnly, () => {
    const result = readPgpass(target, at(file("private", 0o600)))
    assert.equal(result.password?.reveal(), "hunter2")
    assert.equal(result.warning, undefined)
  })

  test("gives nothing when no line matches", unixOnly, () => {
    assert.deepEqual(readPgpass({ ...target, user: "bob" }, at(file("other", 0o600))), {})
  })

  for (const mode of [0o640, 0o604, 0o620, 0o610]) {
    test(`is ignored with a warning when its mode is ${mode.toString(8)}`, unixOnly, () => {
      const path = file(`open-${mode}`, mode)
      const result = readPgpass(target, at(path))
      assert.equal(result.password, undefined)
      assert.match(result.warning ?? "", /other users can access it. Run: chmod 600 "/)
      assert.ok(result.warning?.includes(path))
      assert.doesNotMatch(result.warning ?? "", /hunter2/)
    })
  }

  test("is used whatever its mode on Windows", () => {
    const result = readPgpass(target, at(file("windows", 0o644), "win32"))
    assert.equal(result.password?.reveal(), "hunter2")
  })

  test("is silently absent when it does not exist", () => {
    assert.deepEqual(readPgpass(target, at(join(directory, "missing"))), {})
  })

  test("is ignored with a warning when it is a directory", () => {
    const path = join(directory, "folder")
    mkdirSync(path)
    assert.match(readPgpass(target, at(path)).warning ?? "", /not a plain file/)
  })

  const notRoot = { skip: process.platform === "win32" || process.getuid?.() === 0 }
  test("is ignored with a warning when it cannot be read", notRoot, () => {
    const warning = readPgpass(target, at(file("unreadable", 0o000))).warning ?? ""
    assert.match(warning, /could not be read \(EACCES\)/)
  })
})
