import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { same } from "../../../test/helpers/sqlite.ts"
import { removeFolder } from "../../config/disk.ts"
import { systemEnvironment } from "../../config/paths.ts"
import { pathOfUrl, sqliteProfile } from "./profile-rules.ts"

const { files } = sqliteProfile
assert.ok(files !== null)

test("the path of a URL is all that follows its start, as it is written", () => {
  for (const [url, path] of [
    ["sqlite:notes.db", "notes.db"],
    ["sqlite://notes.db", "notes.db"],
    ["SQLITE:./data/notes.db", "./data/notes.db"],
    ["sqlite:///data/notes.db", "/data/notes.db"],
    ["sqlite:/data/notes.db", "/data/notes.db"],
    ["sqlite:~/notes.db", "~/notes.db"],
    // Nothing is decoded: each of these can be in the name of a file.
    ["sqlite:my notes é 漢 #1 50%20.db?mode=ro", "my notes é 漢 #1 50%20.db?mode=ro"],
    [" sqlite:notes.db\n", "notes.db"],
  ] as const) {
    assert.equal(pathOfUrl(url, "linux"), path, url)
    assert.equal(pathOfUrl(url, "win32"), path, url)
  }
})

test("a drive letter is the start of a whole path on Windows only", () => {
  for (const url of ["sqlite:C:/data/a.db", "sqlite://C:/data/a.db", "sqlite:///C:/data/a.db"]) {
    assert.equal(pathOfUrl(url, "win32"), "C:/data/a.db", url)
  }
  assert.equal(pathOfUrl("sqlite:c:\\data\\a.db", "win32"), "c:\\data\\a.db")
  assert.equal(pathOfUrl("sqlite:///C:/data/a.db", "linux"), "/C:/data/a.db")
})

test("a URL without a file, or of a database in memory, is refused with an example", () => {
  for (const url of ["sqlite:", "sqlite://", "sqlite:  "]) {
    assert.throws(() => pathOfUrl(url, "linux"), /names no file\. .* as in sqlite:notes\.db\.$/)
  }
  assert.throws(() => pathOfUrl("sqlite::memory:", "linux"), /in memory would be empty/)
  assert.throws(() => sqliteProfile.readUrl("sqlite::MEMORY:"), /in memory would be empty/)
})

test("a relative path starts from the directory that is given, or from the current one", () => {
  const root = resolve("/work/shop")
  const { target, password, warnings } = sqliteProfile.readUrl("sqlite:a b.db", undefined, root)
  same(target, {
    host: "",
    port: 0,
    database: join(root, "a b.db"),
    user: "",
    sslMode: "disable",
    sslRootCert: null,
    readOnly: false,
    engine: "sqlite",
  })
  assert.equal(password, null)
  assert.equal(warnings.length, 0)
  assert.equal(sqliteProfile.readUrlFields("sqlite:a.db", "ada").database, resolve("a.db"))
  assert.equal(files.resolve("../a.db", root), resolve("/work/a.db"))
  assert.equal(files.resolve(resolve("/a.db"), root), resolve("/a.db"))
  assert.equal(files.resolve("~/a.db", root), join(systemEnvironment().home, "a.db"))
})

test("a database is an empty file, or one that starts as SQLite does", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "postuisql-"))
  t.after(() => removeFolder(folder))
  const write = (name: string, content: string) => {
    writeFileSync(join(folder, name), content)
    return join(folder, name)
  }
  assert.equal(files.isDatabase(write("empty é #1", "")), true)
  assert.equal(files.isDatabase(write("notes", "SQLite format 3\0 and the rest")), true)
  // Its first bytes are read too, which an empty file does not need.
  assert.equal(files.isDatabase(write("notes é 漢.db", "SQLite format 3\0 and the rest")), true)
  assert.equal(files.isDatabase(write("text.db", "SQLite format 3, or so")), false)
  assert.equal(files.isDatabase(write("text é 漢.db", "SQLite format 3, or so")), false)
  assert.equal(files.isDatabase(write("short.db", "SQL")), false)
  assert.equal(files.isDatabase(join(folder, "missing.db")), false)
  assert.equal(files.isDatabase(`${folder}\0`), false)
  mkdirSync(join(folder, "folder.db"))
  assert.equal(files.isDatabase(join(folder, "folder.db")), false)
})

test("a word that can only be a file ends as the files of SQLite do", () => {
  for (const word of ["a.db", "data/A.DB3", "a.sqlite", "a.sqlite3"]) {
    assert.equal(files.isNamedAsOne(word), true, word)
  }
  for (const word of ["shop", "db", "shop.dbx", "shop.sql", "a.db.bak"]) {
    assert.equal(files.isNamedAsOne(word), false, word)
  }
})
