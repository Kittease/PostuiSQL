// `test/programs/config/file-reader.ts` reads a file in parts natively.
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { openTextReader } from "./text-files.ts"

const directory = mkdtempSync(join(tmpdir(), "postuisql-"))
after(() => rmSync(directory, { recursive: true, force: true }))

/** How many bytes are read at a time. */
const part = 256 * 1024

function written(name: string, content: string | Buffer): string {
  const path = join(directory, name)
  writeFileSync(path, content)
  return path
}

/** Reads a file to its end. */
async function partsOf(path: string): Promise<string[]> {
  const reader = openTextReader(path)
  assert.ok(reader !== null)
  try {
    const parts: string[] = []
    for (let text = await reader.read(); text !== null; text = await reader.read()) {
      parts.push(text)
    }
    assert.equal(await reader.read(), null)
    return parts
  } finally {
    await reader.close()
  }
}

test("a long file comes in parts, which never cut a character", async () => {
  for (const character of ["x", "é", "漢", "🐘"]) {
    for (let before = 0; before < 4; before++) {
      const text = "a".repeat(before) + character.repeat(200_000)
      const parts = await partsOf(written("long.csv", text))
      assert.ok(parts.length > 1 || text.length < part)
      assert.equal(parts.join(""), text, `${character} after ${before}`)
    }
  }
})

test("only the byte order mark of the start is dropped", async () => {
  const text = `${"a".repeat(part - 3)}\uFEFFb`
  assert.equal((await partsOf(written("bom.csv", `\uFEFF${text}`))).join(""), text)
  assert.deepEqual(await partsOf(written("empty.csv", "")), [])
})

test("a file that does not exist is null, and what cannot be read is an error that names it", async () => {
  assert.equal(openTextReader(join(directory, "missing.csv")), null)
  const wrong = /wrong\.csv: it is not UTF-8 text/
  await assert.rejects(partsOf(written("wrong.csv", Buffer.from("é,1\n", "latin1"))), wrong)
  // The start of a character, at the end of the file and where a part ends.
  for (const bytes of [
    Buffer.from("a\u{1F418}").subarray(0, 4),
    Buffer.concat([Buffer.alloc(part - 1, "a"), Buffer.from([0xf0, 0x61])]),
  ]) {
    await assert.rejects(partsOf(written("wrong.csv", bytes)), wrong)
  }
  const unreadable = async () => partsOf(directory)
  await assert.rejects(unreadable, /Could not read .*postuisql-/)
})

test("there is no part left once the reader is closed", async () => {
  const reader = openTextReader(written("closed.csv", "a,b\n"))
  await reader?.close()
  await reader?.close()
  assert.equal(await reader?.read(), null)
})
