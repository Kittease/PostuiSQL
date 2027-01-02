// Reading the saved queries: the tree of the panel, and the buffers of the snippets whose file was
// changed by another program.
import { reportFiles } from "../../config/reports.ts"
import { pathOfItem } from "../../config/scoped-files.ts"
import { snippetFiles } from "../../config/snippets.ts"
import {
  type Report,
  type ScopedRef,
  type Snippet,
  snippetText,
  visible,
} from "../../core/index.ts"
import { notify } from "../actions.ts"
import { contentOf } from "../buffers/buffers.ts"
import { goToId } from "../components/list.ts"
import { type EditorState, isModified, isSameFile, linesOf } from "../editor/editor.ts"
import type { App } from "../panel.ts"
import { readFiles, type SavedFiles } from "../report/report.ts"
import type { AppState } from "../state.ts"
import { showTree } from "./tree.ts"

/** How often the files are looked at, in milliseconds, while something shows them. */
export const followDelayMs = 2000

/**
 * Reads the snippets and the reports again and shows them, in the panel and in the buffers that
 * have no change of their own.
 *
 * @param goTo the id of the row to put the cursor on. Without it, the cursor stays where it is.
 */
export async function loadQueries(app: App, goTo?: string): Promise<void> {
  const { state } = app
  const { queries } = state
  queries.reads++
  const read = queries.reads
  try {
    const files = await readFiles(app)
    if (read === queries.reads) {
      showFiles(app, files)
    }
  } catch (error) {
    if (queries.status === "loading") {
      queries.status = "failed"
    }
    throw error
  }
  if (goTo !== undefined) {
    goToId(queries.list, goTo)
  }
}

/** Reads the files again and gives one snippet as it is now. Throws when its file is gone. */
export async function readSnippet(app: App, { scope, name }: ScopedRef): Promise<Snippet> {
  await loadQueries(app)
  const snippet = app.state.queries.snippets.find((one) => one.scope === scope && one.name === name)
  if (snippet === undefined) {
    throw new Error(`The file ${visible(name)}.sql is gone or cannot be read.`)
  }
  return snippet
}

/** Shows what was read. Returns whether anything is different on the screen. */
function showFiles(app: App, files: SavedFiles): boolean {
  const { state, services } = app
  const { queries } = state
  const { snippets, reports } = files
  const isSame =
    queries.status === "ready" &&
    sameSnippets(snippets, queries.snippets) &&
    sameReports(reports, queries.reports)
  if (!isSame) {
    showTree(state, services.config.directories, snippets, reports)
  }
  const told = tellUnread(app, files)
  // Each connection has its own text of a snippet, and all of them follow the same file.
  let reread = false
  app.everyWorkspace((one) => {
    reread = readBuffersAgain(one.state, snippets) || reread
  })
  return !isSame || told || reread
}

function sameSnippets(some: readonly Snippet[], others: readonly Snippet[]): boolean {
  return (
    some.length === others.length &&
    some.every(({ scope, name, text }, index) => {
      const other = others[index]
      return other?.scope === scope && other.name === name && other.text === text
    })
  )
}

/** Only their names are shown: a report is read again when it is opened. */
function sameReports(some: readonly Report[], others: readonly Report[]): boolean {
  return (
    some.length === others.length &&
    some.every(({ scope, name }, index) => {
      const other = others[index]
      return other?.scope === scope && other.name === name
    })
  )
}

/**
 * Says why files are not in the list, once for each. Those that are listed say their mistakes when
 * they are opened. Returns whether there was something new.
 */
function tellUnread(
  { state, services }: App,
  { snippets, reports, problems }: SavedFiles,
): boolean {
  const { queries } = state
  const { directories } = services.config
  const listed = new Set([
    ...snippets.map(({ scope, name }) => pathOfItem(directories, snippetFiles, scope, name)),
    ...reports.map(({ scope, name }) => pathOfItem(directories, reportFiles, scope, name)),
  ])
  const known = queries.problems.map(({ message }) => message)
  const fresh = problems.filter(
    ({ file, message }) => !listed.has(file) && !known.includes(message),
  )
  queries.problems = problems
  const first = fresh.at(0)
  if (first === undefined) {
    return false
  }
  const others = fresh.length === 1 ? "" : ` And ${fresh.length - 1} more.`
  notify(state, `${visible(first.message)}${others}`, "warning")
  return true
}

/** Says what is wrong in the lines at the top of a snippet that is opened. */
export function tellMistakes({ state, services }: App, { scope, name }: ScopedRef): void {
  const path = pathOfItem(services.config.directories, snippetFiles, scope, name)
  const messages = state.queries.problems.flatMap(({ file, message }) =>
    file === path ? [visible(message)] : [],
  )
  for (const message of messages) {
    notify(state, message, "warning")
  }
}

/** Puts the text of the file in an editor, as one undo step. */
export function readAgain(editor: EditorState, file: Snippet): void {
  editor.vim.settle()
  editor.vim.replaceText(snippetText(file))
  editor.saved = editor.vim.buffer.lines
}

/**
 * Follows the files that changed in the buffers of their snippets. What was typed stays: saving it
 * asks what to do. So does a buffer that is being typed in, until the next time.
 */
function readBuffersAgain(state: AppState, snippets: readonly Snippet[]): boolean {
  let changed = false
  for (const buffer of state.buffers.list) {
    const { open, editor } = contentOf(state, buffer)
    if (open?.kind !== "snippet") {
      continue
    }
    const { scope, name } = open
    const file = snippets.find((snippet) => snippet.scope === scope && snippet.name === name)
    if (file === undefined) {
      continue
    }
    const lines = linesOf(snippetText(file))
    const { vim } = editor
    if (isSameFile(lines, editor.saved)) {
      continue
    }
    if (isSameFile(lines, vim.buffer.lines)) {
      editor.saved = vim.buffer.lines
      changed = true
    } else if (
      !isModified(editor) &&
      vim.mode === "normal" &&
      vim.pending === "" &&
      vim.playing === undefined
    ) {
      readAgain(editor, file)
      notify(state, `${visible(name)}.sql changed on the disk, and was read again.`)
      changed = true
    }
  }
  return changed
}

/** Whether something on the screen, or behind it, shows the files. */
function isShown(state: AppState): boolean {
  return (
    state.focus === "queries" ||
    state.buffers.list.some((buffer) => contentOf(state, buffer).open?.kind === "snippet")
  )
}

/**
 * Looks at the files from time to time, until `stopFollowing`. A failure is left for the next time. It
 * is called once for all the connections: that of `app` can close before the others.
 */
export function followFiles(app: App): void {
  const { state, services } = app
  const { queries } = state
  queries.stopFollowing = services.clock.after(followDelayMs, () => {
    void look(app).then(() => {
      if (queries.stopFollowing !== null) {
        followFiles(app)
      }
    })
  })
}

async function look(app: App): Promise<void> {
  const { queries } = app.state
  const readers: App[] = []
  app.everyWorkspace((one) => {
    if (isShown(one.state)) {
      readers.push(one)
    }
  })
  // The one on the screen when it shows them: it is told what is wrong.
  const reader = readers.at(0)
  if (reader === undefined) {
    return
  }
  const read = queries.reads
  try {
    const files = await readFiles(reader)
    // The files were read or written meanwhile: these are older.
    if (read === queries.reads && showFiles(reader, files)) {
      app.redraw()
    }
  } catch {
    // Nobody asked for this read. What the user does next with the files says what is wrong.
  }
}

/** Stops looking at the files. */
export function stopFollowing({ queries }: AppState): void {
  queries.stopFollowing?.()
  queries.stopFollowing = null
}
