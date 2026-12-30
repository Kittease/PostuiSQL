import assert from "node:assert/strict"
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { describe, type TestContext, test } from "node:test"
import { createExternalEditor, type ExternalEditorOptions } from "./external-editor.ts"

const ended = { status: 0, signal: null }

/** A folder for the temporary files, and what is left in it. */
function workspace(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "postuisql-test-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return { directory, left: () => readdirSync(directory) }
}

/** The command that runs a script with Node, as a user would write it in `$EDITOR`. */
function nodeEditor(t: TestContext, script: string): string {
  const { directory } = workspace(t)
  const file = join(directory, "my editor.cjs")
  writeFileSync(file, script)
  return `"${process.execPath}" "${file}"`
}

describe("the command", () => {
  const cases: [string, NodeJS.Platform, ExternalEditorOptions["env"], string | null, string][] = [
    ["the settings win", "linux", { VISUAL: "code", EDITOR: "ed" }, "hx -v", "hx -v"],
    ["then $VISUAL", "linux", { VISUAL: "code --wait", EDITOR: "ed" }, null, "code --wait"],
    ["then $EDITOR", "linux", { EDITOR: "ed" }, null, "ed"],
    ["blank ones are skipped", "darwin", { VISUAL: " ", EDITOR: "" }, "", "vi"],
    ["then notepad on Windows", "win32", {}, null, "notepad"],
  ]
  for (const [name, platform, env, chosen, expected] of cases) {
    test(name, async (t) => {
      const commands: string[] = []
      const editor = createExternalEditor({
        platform,
        env,
        directory: workspace(t).directory,
        run: async (command) => {
          commands.push(command)
          return ended
        },
      })
      await editor.edit("select 1", chosen)
      assert.deepEqual(commands, [expected])
    })
  }
})

describe("the temporary file", () => {
  /** Edits `text` with an editor that writes `saved`, and returns what comes out. */
  async function edit(t: TestContext, text: string, saved: (content: string) => string) {
    const { directory, left } = workspace(t)
    const editor = createExternalEditor({
      platform: process.platform,
      env: {},
      directory,
      run: async (_command, file) => {
        writeFileSync(file, saved(readFileSync(file, "utf8")))
        return ended
      },
    })
    const result = await editor.edit(text, null)
    assert.deepEqual(left(), [])
    return result
  }

  test("ends with .sql and can only be read by the user", async (t) => {
    const { directory, left } = workspace(t)
    let seen = ""
    const editor = createExternalEditor({
      platform: process.platform,
      env: {},
      directory,
      run: async (_command, file) => {
        seen = readFileSync(file, "utf8")
        assert.equal(basename(file), "query.sql")
        if (process.platform !== "win32") {
          assert.equal(statSync(file).mode & 0o777, 0o600)
          assert.equal(statSync(dirname(file)).mode & 0o777, 0o700)
        }
        // What vim leaves beside the file when it is stopped.
        writeFileSync(join(dirname(file), ".query.sql.swp"), "")
        return ended
      },
    })
    await editor.edit("select 'é漢'", null)
    assert.equal(seen, "select 'é漢'\n")
    assert.deepEqual(left(), [])
  })

  test("is named after what the text is written in", async (t) => {
    const names: string[] = []
    const editor = createExternalEditor({
      platform: process.platform,
      env: {},
      directory: workspace(t).directory,
      run: async (_command, file) => {
        names.push(basename(file))
        return ended
      },
    })
    for (const language of ["sql", "json", "text"] as const) {
      await editor.edit("1", null, language)
    }
    assert.deepEqual(names, ["query.sql", "value.json", "value.txt"])
  })

  test("gives back the same text when nothing is changed", async (t) => {
    for (const text of ["", "select 1;", "select 1;\n", "\n\n", "  a\n\tb  "]) {
      assert.deepEqual(await edit(t, text, (content) => content), { saved: true, text })
    }
  })

  test("can end without a line break, with one of Windows, or be empty", async (t) => {
    for (const [saved, text] of [
      ["a\nb", "a\nb"],
      ["a\r\nb\r\n", "a\r\nb"],
      ["\uFEFFa\n", "a"],
      ["", ""],
    ] as const) {
      assert.deepEqual(await edit(t, "select 1", () => saved), { saved: true, text })
    }
  })

  test("is removed when the editor cannot run or removes the file itself", async (t) => {
    const { directory, left } = workspace(t)
    const failing = createExternalEditor({
      platform: "linux",
      env: {},
      directory,
      run: async () => {
        throw new Error("no shell")
      },
    })
    await assert.rejects(failing.edit("select 1", null), { message: "no shell" })
    const removing = createExternalEditor({
      platform: "linux",
      env: {},
      directory,
      run: async (_command, file) => {
        rmSync(file)
        return ended
      },
    })
    await assert.rejects(removing.edit("select 1", null), { code: "ENOENT" })
    assert.deepEqual(left(), [])
  })
})

describe("a real program", () => {
  const { platform } = process

  test("rewrites the file named after its own arguments", async (t) => {
    const { directory, left } = workspace(t)
    const EDITOR = `${nodeEditor(
      t,
      `const { readFileSync, writeFileSync } = require("node:fs")
      const [flag, file] = process.argv.slice(2)
      writeFileSync(file, flag + " " + readFileSync(file, "utf8").toUpperCase())`,
    )} --wait`
    const editor = createExternalEditor({ platform, env: { EDITOR }, directory })
    assert.deepEqual(await editor.edit("select 1", null), { saved: true, text: "--wait SELECT 1" })
    assert.deepEqual(left(), [])
  })

  test("that fails leaves its changes out", async (t) => {
    const { directory, left } = workspace(t)
    const EDITOR = nodeEditor(
      t,
      `require("node:fs").writeFileSync(process.argv[2], "lost"); process.exitCode = 3`,
    )
    const editor = createExternalEditor({ platform, env: { EDITOR }, directory })
    assert.deepEqual(await editor.edit("select 1", null), {
      saved: false,
      reason: "Text unchanged: the editor failed (code 3).",
    })
    assert.deepEqual(left(), [])
    assert.equal(process.listenerCount("SIGINT"), 0)
  })

  const posix = { skip: platform === "win32" && "cmd.exe has no code of its own for these" }

  test("that is not installed is named, with what to change", posix, async (t) => {
    const { directory, left } = workspace(t)
    // The shell says it too, on the terminal: not in the report of the tests.
    const missing = "2>/dev/null postuisql-no-such-editor"
    for (const [env, chosen, decidedBy] of [
      [{ EDITOR: missing }, null, "$EDITOR"],
      [{ VISUAL: missing, EDITOR: "true" }, null, "$VISUAL"],
      [{ EDITOR: "true" }, missing, "editor.command"],
    ] as const) {
      const editor = createExternalEditor({ platform, env, directory })
      assert.deepEqual(await editor.edit("select 1", chosen), {
        saved: false,
        reason: `"${missing}" was not found. Set ${decidedBy}.`,
      })
    }
    assert.deepEqual(left(), [])
  })

  test("that is stopped by a signal is a failure", posix, async (t) => {
    const editor = createExternalEditor({ platform, env: {}, directory: workspace(t).directory })
    assert.deepEqual(await editor.edit("select 1", "kill -TERM $$;"), {
      saved: false,
      reason: "Text unchanged: the editor was stopped by SIGTERM.",
    })
  })
})
