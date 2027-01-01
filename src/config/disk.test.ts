import assert from "node:assert/strict"
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { afterEach, beforeEach, describe, test } from "node:test"
import {
  exists,
  makeFolder,
  makeTemporaryFolder,
  openNewFile,
  openToAppend,
  readStart,
  removeFile,
  removeFolder,
  setPermissions,
  writeNewFile,
  writeText,
} from "./disk.ts"

const system = process.platform
const actAs = (platform: NodeJS.Platform) =>
  Object.defineProperty(process, "platform", { value: platform })

// What is done on Windows works on every system, so all of them test it.
for (const platform of new Set([system, "win32"] as const)) {
  describe(`files on ${platform}`, () => {
    const before = process.cwd()
    let root = ""
    const at = (...parts: string[]) => join(root, ...parts)

    beforeEach(() => {
      root = realpathSync(mkdtempSync(join(tmpdir(), "postuisql-")))
      actAs(platform)
    })
    afterEach(() => {
      actAs(system)
      assert.equal(process.cwd(), before)
      rmSync(root, { recursive: true, force: true })
    })

    for (const name of ["plain", "José 漢🐘"]) {
      test(`folders below ${name}`, () => {
        makeFolder(at(name, "été", "b"), 0o700)
        makeFolder(at(name, "été", "b"), 0o700)
        makeFolder(at(name, "été", "ü"), 0o700)
        assert.deepEqual(readdirSync(root), [name])
        assert.deepEqual(readdirSync(at(name)), ["été"])
        assert.deepEqual(readdirSync(at(name, "été")).sort(), ["b", "ü"])
      })

      test(`a file in place of a folder, ${name}`, () => {
        writeFileSync(at(name), "text")
        assert.throws(() => makeFolder(at(name), 0o700))
        assert.throws(() => makeFolder(at(name, "a", "b"), 0o700))
        assert.deepEqual(readdirSync(root), [name])
        assert.equal(readFileSync(at(name), "utf8"), "text")
      })

      test(`files named ${name}`, () => {
        writeNewFile(at(name), "one", 0o600)
        assert.throws(() => openNewFile(at(name), 0o600), { code: "EEXIST" })
        const file = openToAppend(at(name), 0o600)
        setPermissions(at(name), 0o600)
        writeText(file, " é")
        closeSync(file)
        assert.equal(readFileSync(at(name), "utf8"), "one é")
        assert.equal(exists(at(name)), true)
        removeFile(at(name))
        removeFile(at(name))
        assert.equal(exists(at(name)), false)
        assert.deepEqual(readdirSync(root), [])
      })

      test(`the first bytes of a file named ${name}`, () => {
        writeFileSync(at(name), "abc")
        assert.deepEqual([...readStart(at(name), 2)], [97, 98])
        assert.deepEqual([...readStart(at(name), 5)], [97, 98, 99, 0, 0])
        assert.throws(() => readStart(at("missing"), 2), { code: "ENOENT" })
      })

      test(`a folder named ${name} is removed only with all it holds`, () => {
        mkdirSync(at(name, "é", "b"), { recursive: true })
        writeFileSync(at(name, "é", "漢"), "")
        assert.throws(() => removeFile(at(name)))
        assert.deepEqual(readdirSync(at(name)), ["é"])
        removeFolder(at(name))
        removeFolder(at(name))
        assert.deepEqual(readdirSync(root), [])
      })

      test(`a link named ${name} is removed, and not what it leads to`, () => {
        mkdirSync(at("kept"))
        writeFileSync(at("kept", "é"), "")
        // Windows lets every user create this kind of link.
        symlinkSync(at("kept"), at(name), "junction")
        removeFile(at(name))
        mkdirSync(at("folder"))
        symlinkSync(at("kept"), at("folder", name), "junction")
        removeFolder(at("folder"))
        assert.deepEqual(readdirSync(root), ["kept"])
        assert.deepEqual(readdirSync(at("kept")), ["é"])
      })

      test(`temporary folders in ${name}`, () => {
        mkdirSync(at(name))
        const folders = [1, 2].map(() => makeTemporaryFolder(at(name, "postuisql-")))
        assert.deepEqual(readdirSync(at(name)).sort(), folders.map((path) => basename(path)).sort())
        assert.ok(folders.every((path) => statSync(path).isDirectory()))
      })
    }

    test("nothing is there", () => {
      assert.equal(exists(at("é", "b")), false)
      removeFile(at("é", "b"))
      removeFolder(at("é", "b"))
      assert.throws(() => openNewFile(at("é", "b"), 0o600), { code: "ENOENT" })
    })
  })
}
