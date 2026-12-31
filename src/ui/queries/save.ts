// Saving the text of the SQL panel in the file of a snippet.

import { pathOfItem } from "../../config/scoped-files.ts"
import { parseSnippet, snippetFiles } from "../../config/snippets.ts"
import {
  endWithLineBreak,
  type Scope,
  type Snippet,
  snippetText,
  visible,
} from "../../core/index.ts"
import { notify } from "../actions.ts"
import type { BufferContent } from "../buffers/buffers.state.ts"
import { bufferOf, contentOf, setOpen } from "../buffers/buffers.ts"
import { countChanges } from "../changes.ts"
import { confirm, select } from "../components/dialog.ts"
import { type EditorState, isModified, isSameFile, isSameText, linesOf } from "../editor/editor.ts"
import type { App } from "../panel.ts"
import { describeScope } from "../profiles/profile-form.ts"
import { loadQueries, readAgain } from "./files.ts"
import { acceptsTwin, usualScope } from "./scopes.ts"
import { idOf } from "./tree.ts"

/**
 * Writes a text as a file does: with its line breaks, and the mark that some editors put first. A
 * file that already has this text stays as it is, whatever its end.
 */
function asWritten(text: string, saved: Snippet): string {
  const file = saved.text
  if (isSameText(linesOf(text), linesOf(snippetText(saved)))) {
    return file
  }
  const mark = file.startsWith("\uFEFF") ? "\uFEFF" : ""
  const isWindows = file.includes("\r\n") && !/(?<!\r)\n/.test(file)
  const ended = endWithLineBreak(text)
  return mark + (isWindows ? ended.replaceAll("\n", "\r\n") : ended)
}

/** The file of a snippet as it is now, or null when there is none. Throws when it cannot be read. */
async function fileOf({ services }: App, scope: Scope, name: string): Promise<Snippet | null> {
  const { directories, snippets } = services.config
  const { value, problems } = await snippets.list()
  const file = value.find((snippet) => snippet.scope === scope && snippet.name === name)
  if (file !== undefined) {
    return file
  }
  // Writing over a file that cannot be read would lose what it has.
  const path = pathOfItem(directories, snippetFiles, scope, name)
  const problem = problems.find((one) => one.file === path)
  if (problem !== undefined) {
    throw new Error(visible(problem.message))
  }
  return null
}

/** Asks before a change that another program made in the file is lost. Returns whether to write. */
async function mayReplace(app: App, editor: EditorState, file: Snippet): Promise<boolean> {
  const lines = linesOf(snippetText(file))
  if (isSameFile(lines, editor.saved) || isSameFile(lines, editor.vim.buffer.lines)) {
    return true
  }
  const answer = await select(app, {
    title: `${visible(file.name)}.sql changed`,
    message: "Another program changed this file since it was opened here.",
    options: [
      { value: "replace", label: "Replace the file with this text" },
      { value: "read", label: "Read the file, in place of this text" },
      { value: "stay", label: "Do nothing" },
    ],
    value: "stay",
  })
  if (answer === "read") {
    readAgain(editor, file)
  }
  return answer === "replace"
}

/**
 * Writes the text of a snippet buffer to its file, after a question when the file is no longer the
 * one that was opened. Returns whether it is written. Rejects when it cannot be.
 */
export async function saveSnippet(app: App, content: BufferContent): Promise<boolean> {
  const { open, editor } = content
  if (open?.kind !== "snippet") {
    return false
  }
  const { scope, name } = open
  const file = await fileOf(app, scope, name)
  if (file !== null && !(await mayReplace(app, editor, file))) {
    return false
  }
  const { lines, text } = editor.vim.buffer
  const written = file === null ? endWithLineBreak(text) : asWritten(text, file)
  await app.services.config.snippets.save(parseSnippet({ scope, name }, written))
  // Not the lines of now: more can have been typed meanwhile.
  editor.saved = lines
  await loadQueries(app)
  return true
}

/**
 * Saves the snippet on the screen, for `:w`. Returns false when the command is about the queued
 * changes: there is no snippet, or nothing of it is left to save.
 */
export function saveShown(app: App): boolean {
  const { state } = app
  const { open, editor, report, queue } = state
  const queued = queue.changes.length
  if (report.opened !== null || (queued > 0 && !isModified(editor))) {
    return false
  }
  if (open?.kind === "snippet") {
    const content = contentOfShown(app)
    app.run(async () => {
      if (content !== null && (await saveSnippet(app, content))) {
        const left =
          queued === 0 ? "" : ` ${countChanges(queued)} still queued: type :w again to review.`
        notify(state, `${visible(open.name)}.sql is saved.${left}`, "success")
      }
    })
    return true
  }
  if (queued === 0 && open?.kind !== "table" && editor.vim.buffer.text.trim() !== "") {
    notify(state, "This query has no file yet. Type :saveas <name> to save it as a snippet.")
    return true
  }
  return false
}

function contentOfShown({ state }: App): BufferContent | null {
  const { list, active } = state.buffers
  const buffer = list.find(({ id }) => id === active)
  return buffer === undefined ? null : contentOf(state, buffer)
}

/** Saves the text of the SQL panel as a snippet, in the scope that the user picks. */
export async function saveAs(app: App, name: string): Promise<void> {
  const { state, services } = app
  const { config } = services
  const id = state.buffers.active
  const content = contentOfShown(app)
  if (content === null) {
    return
  }
  if (state.report.opened !== null) {
    notify(state, "A report hides the SQL panel. Close it to see what you save.", "warning")
    return
  }
  const { open, editor } = content
  const scope = await askScope(app, name, open?.kind === "snippet" ? open.scope : usualScope(state))
  if (scope === null) {
    return
  }
  if (open?.kind === "snippet" && open.scope === scope && open.name === name) {
    if (await saveSnippet(app, content)) {
      notify(state, `${visible(name)}.sql is saved.`, "success")
    }
    return
  }
  if (bufferOf(state, { kind: "snippet", scope, name }) !== null) {
    const message = `${visible(name)} is open in another buffer. Close it, or choose another name.`
    notify(state, message, "warning")
    return
  }
  const place = describeScope(config.directories, scope)
  if ((await fileOf(app, scope, name)) !== null) {
    const accepted = await confirm(app, {
      title: `Replace ${visible(name)}`,
      message: `There is already a snippet named ${visible(name)} in ${place}. Its text will be lost.`,
      yes: "Replace",
      danger: true,
    })
    if (!accepted) {
      return
    }
  } else if (!(await acceptsTwin(app, "snippet", scope, name))) {
    return
  }
  const { lines, text } = editor.vim.buffer
  await config.snippets.save(parseSnippet({ scope, name }, endWithLineBreak(text)))
  editor.saved = lines
  setOpen(state, id, { kind: "snippet", scope, name })
  await loadQueries(app, idOf("snippet", scope, name))
  notify(state, `${visible(name)}.sql is saved in ${place}.`, "success")
}

/** Asks which scope to save in. The home directory only has one, and nothing to ask. */
async function askScope(app: App, name: string, usual: Scope): Promise<Scope | null> {
  const { directories } = app.services.config
  if (directories.repo === null) {
    return "user"
  }
  const scopes: readonly Scope[] = ["repo", "user"]
  const picked = await select(app, {
    title: `Save ${visible(name)} in`,
    options: scopes.map((scope) => ({ value: scope, label: describeScope(directories, scope) })),
    value: usual,
  })
  return scopes.find((scope) => scope === picked) ?? null
}
