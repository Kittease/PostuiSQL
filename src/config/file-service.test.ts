import assert from "node:assert/strict"
import {
  chmodSync,
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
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
import type { FileService } from "../core/index.ts"
import { createFileService } from "./file-service.ts"
import { systemEnvironment } from "./paths.ts"

const onWindows = process.platform === "win32"
const sample = "Zoë\t🐘\r\nlast line without an end"
let root = ""
let files: FileService

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "postuisql-"))
  const home = join(root, "home")
  files = createFileService({ ...systemEnvironment(), env: { HOME: home, USERPROFILE: home } })
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const mode = (path: string) => statSync(path).mode & 0o777

describe("writeText", () => {
  test("creates the folders, then replaces the file and leaves nothing else", async () => {
    const file = join(root, "a", "b", "out.csv")
    await files.writeText(file, "a longer text than the next one, by far")
    await files.writeText(file, sample)
    assert.equal(readFileSync(file, "utf8"), sample)
    assert.equal(await files.readText(file), sample)
    assert.deepEqual(readdirSync(join(root, "a", "b")), ["out.csv"])
  })

  test("a reader that holds the old file reads it to its end", {
    skip: onWindows && "Windows may refuse to replace an open file",
  }, async () => {
    const file = join(root, "out.csv")
    writeFileSync(file, "the old text")
    const reader = openSync(file, "r")
    try {
      await files.writeText(file, "new")
      assert.equal(readFileSync(reader, "utf8"), "the old text")
      assert.equal(readFileSync(file, "utf8"), "new")
    } finally {
      closeSync(reader)
    }
  })

  test("a failure names the file, and keeps what was there", async () => {
    const folder = join(root, "folder")
    mkdirSync(join(folder, "kept"), { recursive: true })
    await assert.rejects(files.writeText(folder, "x"), (error: Error) =>
      error.message.startsWith(`Could not save ${folder}: `),
    )
    assert.deepEqual(readdirSync(root), ["folder"])
    assert.deepEqual(readdirSync(folder), ["kept"])
  })
})

describe("appendText", () => {
  test("creates the file and its folders, then adds to the end", async () => {
    const file = join(root, "state", "history")
    await files.appendText(file, "one\n")
    await files.appendText(file, sample)
    assert.equal(readFileSync(file, "utf8"), `one\n${sample}`)
  })

  test("a failure names the file", async () => {
    await assert.rejects(files.appendText(root, "x"), (error: Error) =>
      error.message.startsWith(`Could not save ${root}: `),
    )
  })
})

describe("openWriter", () => {
  test("shows the file only once it is finished", async () => {
    const file = join(root, "a", "out.csv")
    const writer = await files.openWriter(file)
    await writer.write("Zoë\t")
    await writer.write("🐘\r\n")
    assert.equal(await files.kindOf(file), null)
    await writer.write("last line without an end")
    await writer.finish()
    await writer.discard()
    assert.equal(readFileSync(file, "utf8"), sample)
    assert.deepEqual(readdirSync(join(root, "a")), ["out.csv"])
  })

  test("discard keeps what was there, and leaves nothing else", async () => {
    const file = join(root, "out.csv")
    writeFileSync(file, "the old text")
    const writer = await files.openWriter(file)
    await writer.write("new")
    assert.equal(readFileSync(file, "utf8"), "the old text")
    await writer.discard()
    await writer.discard()
    assert.equal(readFileSync(file, "utf8"), "the old text")
    assert.deepEqual(readdirSync(root), ["out.csv"])
    await assert.rejects(writer.write("more"), { message: /^Could not save .*out\.csv: / })
  })

  test("a file that cannot take its place is dropped by discard", async () => {
    const file = join(root, "out.csv")
    const writer = await files.openWriter(file)
    await writer.write("new")
    mkdirSync(join(file, "kept"), { recursive: true })
    await assert.rejects(writer.finish(), { message: /^Could not save .*out\.csv: / })
    await writer.discard()
    assert.deepEqual(readdirSync(root), ["out.csv"])
    assert.deepEqual(readdirSync(file), ["kept"])
  })

  test("a failure at the start names the file", async () => {
    writeFileSync(join(root, "file"), "")
    const file = join(root, "file", "out.csv")
    await assert.rejects(files.openWriter(file), (error: Error) =>
      error.message.startsWith(`Could not save ${file}: `),
    )
  })

  test("keeps the permissions of the file it replaces", { skip: onWindows }, async () => {
    const file = join(root, "out.csv")
    writeFileSync(file, "")
    chmodSync(file, 0o640)
    const writer = await files.openWriter(file)
    await writer.finish()
    assert.equal(mode(file), 0o640)
  })
})

describe("kindOf", () => {
  test("tells files, folders and nothing apart, in the home directory too", async () => {
    mkdirSync(join(root, "home"))
    writeFileSync(join(root, "home", "out.csv"), "")
    assert.equal(await files.kindOf("~/out.csv"), "file")
    assert.equal(await files.kindOf("~"), "directory")
    assert.equal(await files.kindOf(join(root, "missing", "out.csv")), null)
  })

  test("follows links, and sees one that leads nowhere", { skip: onWindows }, async () => {
    symlinkSync(root, join(root, "link"))
    symlinkSync(join(root, "missing"), join(root, "broken"))
    assert.equal(await files.kindOf(join(root, "link")), "directory")
    assert.equal(await files.kindOf(join(root, "broken")), "file")
  })
})

describe("permissions", { skip: onWindows }, () => {
  for (const method of ["writeText", "appendText"] as const) {
    test(`${method} makes a private file that only its owner reads`, async () => {
      const file = join(root, "state", "session")
      await files[method](file, "x", { private: true })
      assert.equal(mode(file), 0o600)
      assert.equal(mode(join(root, "state")), 0o700)
      chmodSync(file, 0o644)
      await files[method](file, "y", { private: true })
      assert.equal(mode(file), 0o600)
    })

    test(`${method} gives another file the usual permissions, and keeps those it has`, async () => {
      writeFileSync(join(root, "usual"), "")
      const file = join(root, "out.csv")
      await files[method](file, "x")
      assert.equal(mode(file), mode(join(root, "usual")))
      chmodSync(file, 0o640)
      await files[method](file, "y")
      assert.equal(mode(file), 0o640)
    })
  }
})

describe("list", () => {
  test("gives files and folders, sorted by name", async () => {
    mkdirSync(join(root, "b"))
    for (const name of ["c.sql", "a é.sql", ".hidden", "Z"]) {
      writeFileSync(join(root, name), "")
    }
    assert.deepEqual(await files.list(root), [
      { name: ".hidden", kind: "file" },
      { name: "Z", kind: "file" },
      { name: "a é.sql", kind: "file" },
      { name: "b", kind: "directory" },
      { name: "c.sql", kind: "file" },
    ])
  })

  test("follows symbolic links", { skip: onWindows }, async () => {
    mkdirSync(join(root, "folder"))
    symlinkSync(join(root, "folder"), join(root, "link"))
    symlinkSync(join(root, "missing"), join(root, "nowhere"))
    assert.deepEqual(await files.list(root), [
      { name: "folder", kind: "directory" },
      { name: "link", kind: "directory" },
      { name: "nowhere", kind: "file" },
    ])
  })

  test("a folder that does not exist is empty, and a file is an error", async () => {
    assert.deepEqual(await files.list(join(root, "missing")), [])
    const file = join(root, "file")
    writeFileSync(file, "")
    await assert.rejects(files.list(file), (error: Error) =>
      error.message.startsWith(`Could not list ${file}: `),
    )
  })
})

describe("remove", () => {
  test("deletes a file, and does nothing when there is none", async () => {
    const file = join(root, "old.csv")
    writeFileSync(file, "")
    await files.remove(file)
    assert.deepEqual(readdirSync(root), [])
    await files.remove(file)
    await files.remove(join(root, "missing", "file"))
  })

  test("never deletes a folder", async () => {
    const folder = join(root, "folder")
    mkdirSync(folder)
    await assert.rejects(files.remove(folder), (error: Error) =>
      error.message.startsWith(`Could not delete ${folder}: `),
    )
    assert.deepEqual(readdirSync(root), ["folder"])
  })
})

test("a file that does not exist reads as null", async () => {
  assert.equal(await files.readText(join(root, "missing")), null)
  assert.equal(await files.readText(join(root, "missing", "file")), null)
})

test("every method takes ~ for the home directory", async () => {
  await files.writeText("~/out/a.txt", "one")
  await files.appendText("~/out/a.txt", " two")
  assert.equal(readFileSync(join(root, "home", "out", "a.txt"), "utf8"), "one two")
  assert.equal(await files.readText("~/out/a.txt"), "one two")
  assert.deepEqual(await files.list("~"), [{ name: "out", kind: "directory" }])
  await files.remove("~/out/a.txt")
  assert.deepEqual(await files.list("~/out"), [])
})
