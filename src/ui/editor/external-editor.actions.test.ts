import assert from "node:assert/strict"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { createExternalEditor, type ProgramEnd } from "../../config/external-editor.ts"
import { createFakeServices } from "../../core/fakes/index.ts"
import { defaultSettings } from "../../core/index.ts"
import { focusPanel, openObject } from "../actions.ts"

const text = "select *\nfrom orders\nwhere id = 1"

/** The app on the SQL panel, with the cursor on the second line. */
async function openEditor(
  columns = 80,
  rows = 24,
  services = createFakeServices(),
): Promise<UiTest> {
  const ui = openUiTest({ columns, rows, services })
  await ui.settle()
  ui.update((state) => {
    openObject(state, { kind: "query", title: "scratch" }, text)
    focusPanel(state, "sql")
  })
  ui.press("j", "w")
  return ui
}

/**
 * Makes the real external editor, temporary file included, answer the app. Only the program is
 * replaced, by `edit`, which gets the content of the file and returns what it saves.
 */
function useProgram(ui: UiTest, edit: (content: string) => string, end: ProgramEnd) {
  const runs: { command: string; file: string }[] = []
  const editor = createExternalEditor({
    platform: "linux",
    env: { EDITOR: "my-editor" },
    run: async (command, file) => {
      runs.push({ command, file })
      writeFileSync(file, edit(readFileSync(file, "utf8")))
      return end
    },
  })
  ui.services.externalEditor.answer = (before, command) => editor.edit(before, command)
  return runs
}

const buffer = (ui: UiTest) => ui.app.state.editor.vim.buffer

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    test("Ctrl+e shows what the editor saved, as one undo step", async () => {
      const ui = await openEditor(columns, rows)
      const runs = useProgram(ui, (content) => content.replace("orders", "customers\nlimit 5"), {
        status: 0,
        signal: null,
      })
      const cursor = buffer(ui).cursor
      ui.press("ctrl+e")
      await ui.settle()

      assert.equal(ui.lends(), 1)
      assert.equal(runs[0]?.command, "my-editor")
      assert.equal(existsSync(runs[0].file), false)
      assert.match(ui.screen(), /from customers/)
      assert.match(ui.screen(), /limit 5/)
      assert.match(ui.screen(), /5 SQL · scratch \[\+\]/)
      assert.deepEqual(buffer(ui).cursor, cursor)

      ui.press("u")
      assert.equal(buffer(ui).text, text)
      assert.deepEqual(buffer(ui).cursor, cursor)
      ui.press("ctrl+r")
      assert.equal(buffer(ui).text, "select *\nfrom customers\nlimit 5\nwhere id = 1")
      ui.press("u", "u")
      assert.equal(buffer(ui).text, text)
    })

    test("an editor that fails changes nothing and shows a warning", async () => {
      const ui = await openEditor(columns, rows)
      const runs = useProgram(ui, () => "lost", { status: 1, signal: null })
      ui.press("ctrl+e")
      await ui.settle()

      assert.equal(existsSync(runs[0]?.file ?? "."), false)
      assert.equal(buffer(ui).text, text)
      assert.equal(buffer(ui).undo(), false)
      assert.equal(ui.app.state.notifications.at(-1)?.level, "warning")
      assert.match(ui.screen(), /Text unchanged: the editor failed \(code 1\)\./)
    })
  })
}

test("the command of the settings is given to the editor", async () => {
  const services = createFakeServices()
  const { config, externalEditor } = services
  const { ui: look, theme, keys, grid, layout } = defaultSettings
  const editor = { command: "code --wait", autoPairs: true }
  config.loadedSettings = { value: { ui: look, theme, keys, editor, grid, layout }, problems: [] }
  const ui = await openEditor(80, 24, services)
  ui.press("ctrl+e")
  await ui.settle()
  assert.deepEqual(externalEditor.calls, [{ text, command: "code --wait" }])
  ui.press(":")
  ui.terminal.type("set editor.command vim -n")
  ui.press("enter", "ctrl+e")
  await ui.settle()
  assert.deepEqual(externalEditor.calls.at(-1), { text, command: "vim -n" })
})

test("a text that is not changed is said, and is not an undo step", async () => {
  const ui = await openEditor()
  ui.press("ctrl+e")
  await ui.settle()
  assert.match(ui.screen(), /The editor did not change the text\./)
  assert.equal(buffer(ui).undo(), false)
})

test("the cursor stays in a text that became shorter", async () => {
  const ui = await openEditor()
  useProgram(ui, () => "x\n", { status: 0, signal: null })
  ui.press("G", "$", "ctrl+e")
  await ui.settle()
  assert.equal(buffer(ui).text, "x")
  assert.deepEqual(buffer(ui).cursor, { line: 0, column: 0 })
})

test("Ctrl+e opens a single editor at a time, and another one after it", async () => {
  const ui = await openEditor()
  const { externalEditor } = ui.services
  externalEditor.pause()
  ui.press("ctrl+e", "ctrl+e")
  externalEditor.resume()
  await ui.settle()
  assert.equal(externalEditor.calls.length, 1)
  ui.press("ctrl+e")
  await ui.settle()
  assert.equal(externalEditor.calls.length, 2)
})

test("a file that cannot be written is an error, and the editor can be opened again", async () => {
  const ui = await openEditor()
  const { externalEditor } = ui.services
  externalEditor.failNext(new Error("ENOSPC: no space left on device"))
  ui.press("ctrl+e")
  await ui.settle()
  assert.match(ui.screen(), /no space left on device/)
  assert.equal(buffer(ui).text, text)
  ui.press("ctrl+e")
  await ui.settle()
  assert.equal(externalEditor.calls.length, 2)
})

test("Ctrl+e does nothing in insert mode or in another panel", async () => {
  const ui = await openEditor()
  ui.press("i", "ctrl+e", "escape")
  ui.update((state) => focusPanel(state, "schema"))
  ui.press("ctrl+e")
  await ui.settle()
  assert.equal(ui.lends(), 0)
  assert.equal(buffer(ui).text, text)
})
