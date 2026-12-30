import assert from "node:assert/strict"
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, test } from "node:test"
import { writeConfigFile } from "./files.ts"

const onWindows = process.platform === "win32"
let root = ""

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "postuisql-"))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const mode = (path: string) => statSync(path).mode & 0o777

test("writes a file, creates its directories and leaves nothing else behind", () => {
  const directory = join(root, ".postuisql/queries")
  writeConfigFile(join(directory, "a.sql"), "SELECT 'é';\n", "repository")
  writeConfigFile(join(directory, "a.sql"), "SELECT 2;\n", "repository")
  assert.equal(readFileSync(join(directory, "a.sql"), "utf8"), "SELECT 2;\n")
  assert.deepEqual(readdirSync(directory), ["a.sql"])
})

test("replaces the file instead of writing into it", { skip: onWindows }, () => {
  const file = join(root, "config.toml")
  writeConfigFile(file, "old", "user")
  const before = statSync(file).ino
  writeConfigFile(file, "new", "user")
  assert.notEqual(statSync(file).ino, before)
})

test("a failed write keeps the old file, cleans up and names the file", () => {
  // A directory in the way makes the last step, the rename, fail.
  const file = join(root, "config.toml")
  mkdirSync(join(file, "kept"), { recursive: true })
  assert.throws(
    () => writeConfigFile(file, "new", "user"),
    (error: Error) => error.message.startsWith(`Could not save ${file}: `),
  )
  assert.deepEqual(readdirSync(root), ["config.toml"])
  assert.deepEqual(readdirSync(file), ["kept"])
})

describe("permissions", { skip: onWindows }, () => {
  test("user files are 0600 in 0700 directories", () => {
    const file = join(root, ".postuisql/state/history")
    writeConfigFile(file, "", "user")
    assert.equal(mode(file), 0o600)
    assert.equal(mode(join(root, ".postuisql/state")), 0o700)
    assert.equal(mode(join(root, ".postuisql")), 0o700)
  })

  test("a user file that was readable by others is closed when it is saved", () => {
    const file = join(root, "profiles.toml")
    writeFileSync(file, "")
    chmodSync(file, 0o644)
    writeConfigFile(file, "new", "user")
    assert.equal(mode(file), 0o600)
  })

  test("a new repository file has the same permissions as any other new file", () => {
    writeFileSync(join(root, "other"), "")
    writeConfigFile(join(root, "profiles.toml"), "", "repository")
    assert.equal(mode(join(root, "profiles.toml")), mode(join(root, "other")))
  })

  test("an existing repository file keeps its permissions", () => {
    const file = join(root, "profiles.toml")
    writeFileSync(file, "")
    for (const permissions of [0o640, 0o666]) {
      chmodSync(file, permissions)
      writeConfigFile(file, "new", "repository")
      assert.equal(mode(file), permissions)
    }
  })

  test("a symbolic link stays a link and its target is updated", () => {
    mkdirSync(join(root, "dotfiles"))
    writeFileSync(join(root, "dotfiles/config.toml"), "old")
    const link = join(root, "config.toml")
    symlinkSync(join(root, "dotfiles/config.toml"), link)
    writeConfigFile(link, "new", "user")
    assert.equal(lstatSync(link).isSymbolicLink(), true)
    assert.equal(readFileSync(join(root, "dotfiles/config.toml"), "utf8"), "new")
    assert.deepEqual(readdirSync(join(root, "dotfiles")), ["config.toml"])
  })
})
