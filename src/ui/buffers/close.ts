// Closing a buffer, after asking what to do with what was typed in it.
import { parseSnippet } from "../../config/snippets.ts"
import { notify } from "../actions.ts"
import { confirm, select } from "../components/dialog.ts"
import { isModified } from "../editor/editor.ts"
import { wasTyped } from "../filter/typed.ts"
import type { App } from "../panel.ts"
import { closeContent } from "../run/run.ts"
import type { BufferContent } from "./buffers.state.ts"
import { contentOf, nameOf, removeBuffer } from "./buffers.ts"

/**
 * Writes the text of a snippet buffer to its file. Rejects when it cannot be written. Does nothing
 * for a table or a query, which have no file.
 */
export async function saveSnippet({ services }: App, content: BufferContent): Promise<void> {
  const { open, editor } = content
  if (open?.kind !== "snippet") {
    return
  }
  const { buffer } = editor.vim
  const { lines } = buffer
  const { scope, name } = open
  await services.config.snippets.save(parseSnippet({ scope, name }, buffer.text))
  // Not the lines of now: more can have been typed meanwhile.
  editor.saved = lines
}

/** Asks before what was typed is lost. Gives false when the buffer must stay. */
async function mayClose(app: App, content: BufferContent): Promise<boolean> {
  const { open, editor, filter } = content
  if (!isModified(editor)) {
    return true
  }
  const name = nameOf(open)
  if (open?.kind === "snippet") {
    const answer = await select(app, {
      title: `Close ${name}`,
      message: "This snippet has changes that are not saved.",
      options: [
        { value: "save", label: "Save them and close" },
        { value: "discard", label: "Discard them and close" },
        { value: "stay", label: "Stay" },
      ],
    })
    if (answer === "save") {
      await saveSnippet(app, content)
      return !isModified(editor)
    }
    return answer === "discard"
  }
  if (!wasTyped(editor, filter) || editor.vim.buffer.text.trim() === "") {
    return true
  }
  return confirm(app, {
    title: `Close ${name}`,
    message: "What you typed in the SQL panel will be lost.",
    yes: "Close",
    danger: true,
  })
}

/** Closes the buffer on the screen, and shows the one before it. */
export async function closeBuffer(app: App): Promise<void> {
  const { state } = app
  const { buffers, run } = state
  const id = buffers.active
  const active = buffers.list.find((buffer) => buffer.id === id)
  if (active === undefined) {
    return
  }
  if (state.report.opened !== null) {
    notify(
      state,
      "A report hides this buffer. Close the report to see it, then close it.",
      "warning",
    )
    return
  }
  if (run.running && run.buffer === id) {
    notify(
      state,
      "A statement of this buffer is still running. Cancel it first, or wait for it to end.",
      "warning",
    )
    return
  }
  if (!(await mayClose(app, contentOf(state, active)))) {
    return
  }
  const closed = removeBuffer(state, id)
  if (closed !== null) {
    closeContent(app, closed)
  }
}
