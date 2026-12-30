import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { createTextFiles } from "./text-files.ts"

const directory = mkdtempSync(join(tmpdir(), "postuisql-"))
after(() => rmSync(directory, { recursive: true, force: true }))
const files = createTextFiles()

function written(name: string, content: string | Buffer): string {
  const path = join(directory, name)
  writeFileSync(path, content)
  return path
}

test("reads UTF-8 text, without its byte order mark", async () => {
  assert.equal(await files.readText(written("a.sql", "SELECT 'é🐘';\n")), "SELECT 'é🐘';\n")
  assert.equal(await files.readText(written("bom.sql", "\uFEFFSELECT 1")), "SELECT 1")
})

test("a file that does not exist is null", async () => {
  assert.equal(await files.readText(join(directory, "missing.sql")), null)
})

test("what cannot be read is an error that names the file", async () => {
  const latin1 = written("latin1.sql", Buffer.from("SELECT 'é'", "latin1"))
  await assert.rejects(files.readText(latin1), /latin1\.sql: it is not UTF-8 text/)
  await assert.rejects(files.readText(directory), /Could not read .*postuisql-/)
})
