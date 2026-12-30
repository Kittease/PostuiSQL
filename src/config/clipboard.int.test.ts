// Uses the real clipboard of this computer, and puts back what it held.
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { buildLimit } from "../../scripts/limits.ts"
import { type SystemClipboard, systemClipboard } from "../../test/helpers/system-clipboard.ts"
import { sample } from "../../test/programs/clipboard.ts"
import { runTool } from "./run-tool.ts"

const program = fileURLToPath(new URL("../../test/programs/clipboard.ts", import.meta.url))
const build = fileURLToPath(new URL("../../scripts/build.ts", import.meta.url))
const clipboard = await systemClipboard()

describe("the real clipboard", { skip: typeof clipboard === "string" && clipboard }, () => {
  if (typeof clipboard === "string") {
    return
  }
  const real: SystemClipboard = clipboard
  const directory = mkdtempSync(join(tmpdir(), "postuisql-"))
  after(() => rmSync(directory, { recursive: true, force: true }))

  /** Copies with a program, then reads what is on the clipboard. */
  async function copyWith(command: string, args: string[]): Promise<string> {
    const restore = await real.save()
    try {
      const { status, stderr } = await runTool(command, [...args, "copy"], "")
      assert.equal(status, 0, stderr)
      return await real.read()
    } finally {
      await restore()
    }
  }

  /** Not `assert.equal`, whose message would show the clipboard of the user. */
  function check(found: string): void {
    assert.ok(found === sample, `${found.length} characters in place of ${sample.length}`)
  }

  test("gives back every character", async () => {
    check(await copyWith(process.execPath, [program]))
  })

  test("gives back every character copied by a native executable", async () => {
    const executable = join(directory, "clipboard.exe")
    // A build can take a minute on a busy computer.
    const args = [build, program, executable]
    const { status, stderr } = await runTool(process.execPath, args, "", buildLimit(300_000))
    assert.equal(status, 0, stderr)
    check(await copyWith(executable, []))
  })
})
