// Creating, copying, renaming and deleting snippets from the panel, and the last two for reports.
import { reportFiles } from "../../config/reports.ts"
import { parseSnippet, snippetFiles } from "../../config/snippets.ts"
import { findByName, type Scope, type ScopedRef, snippetText, visible } from "../../core/index.ts"
import { notify } from "../actions.ts"
import { bufferOf, contentOf, forgetSnippet, setOpen } from "../buffers/buffers.ts"
import { confirm, type FormNote, type FormValues, form } from "../components/dialog.ts"
import { copyText } from "../copy/text.ts"
import { type EditorState, isModified } from "../editor/editor.ts"
import { openSnippet } from "../open-snippet.ts"
import type { App } from "../panel.ts"
import { describeScope } from "../profiles/profile-form.ts"
import { sentence } from "../session.ts"
import type { AppState } from "../state.ts"
import { loadQueries, readSnippet } from "./files.ts"
import type { QueryEntry } from "./queries.state.ts"
import { acceptsTwin, hasName, usualScope } from "./scopes.ts"
import { currentEntry, idOf } from "./tree.ts"

/** The folder that something new goes in: the one of the row under the cursor, or nothing. */
function folderOf(entry: QueryEntry | null): string {
  if (entry === null || entry.kind === "report") {
    return ""
  }
  return entry.kind === "folder"
    ? `${entry.name}/`
    : entry.name.slice(0, entry.name.lastIndexOf("/") + 1)
}

/**
 * Asks for the name and the scope of a snippet, creates its file and opens it. The form comes back
 * with what was typed when the file cannot be written, or when the user declines a warning.
 */
export async function createSnippet(app: App): Promise<void> {
  const { state, services } = app
  const { config } = services
  const { directories } = config
  const entry = currentEntry(state)
  const scopes: readonly Scope[] = directories.repo === null ? ["user"] : ["repo", "user"]
  let values: FormValues | null = null
  let note: FormNote | null = null
  for (;;) {
    values = await form(app, {
      title: "New snippet",
      fields: [
        {
          name: "name",
          label: "Name",
          value: values?.name ?? folderOf(entry),
          placeholder: "sales/revenue",
          required: true,
          validate: (name, { scope }) =>
            hasName(state, "snippet", scope === "repo" ? "repo" : "user", name.trim())
              ? "This name is already used there."
              : null,
        },
        {
          name: "scope",
          label: "Save in",
          kind: "choice",
          value: values?.scope ?? entry?.scope ?? usualScope(state),
          options: scopes.map((scope) => ({
            value: scope,
            label: describeScope(directories, scope),
          })),
        },
      ],
      note,
    })
    if (values === null) {
      return
    }
    const scope: Scope = values.scope === "repo" ? "repo" : "user"
    const name = (values.name ?? "").trim()
    note = null
    try {
      if (!(await acceptsTwin(app, "snippet", scope, name))) {
        continue
      }
      // It can have been created since the form was opened, and saving would empty it.
      await loadQueries(app)
      if (hasName(state, "snippet", scope, name)) {
        note = { level: "error", text: "A snippet with this name was created meanwhile." }
        continue
      }
      const snippet = parseSnippet({ scope, name }, "")
      await config.snippets.save(snippet)
      await loadQueries(app, idOf("snippet", scope, name))
      openSnippet(app, snippet)
    } catch (error) {
      note = { level: "error", text: `The snippet was not created. ${sentence(error)}` }
      continue
    }
    const place = describeScope(directories, scope)
    notify(state, `${visible(name)}.sql is in ${place}. Write its SQL, then :w saves it.`)
    return
  }
}

/**
 * Copies the text of the snippet under the cursor, its header included, as its file is now: what is
 * typed in its buffer and not saved is not in it.
 */
export async function copySnippet(app: App): Promise<void> {
  const { state } = app
  const entry = currentEntry(state)
  if (entry?.kind !== "snippet") {
    notify(state, "Only a snippet has SQL to copy. Put the cursor on one.")
    return
  }
  const { scope, name } = entry
  const text = snippetText(await readSnippet(app, { scope, name }))
  if (text === "") {
    notify(state, `${visible(name)}.sql is empty: there is nothing to copy.`)
    return
  }
  const buffer = bufferOf(state, { kind: "snippet", scope, name })
  const isTyped = buffer !== null && isModified(contentOf(state, buffer).editor)
  await copyText(app, `SQL of ${visible(name)}`, text, isTyped ? ", as it was last saved" : "")
}

/** The names of the reports with a block that shows a snippet. */
function reportsWith({ queries }: AppState, name: string): string[] {
  return queries.reports
    .filter(({ blocks }) =>
      blocks.some(({ source }) => source.kind === "snippet" && source.name === name),
    )
    .map((report) => visible(report.name))
}

/** Says that reports look for a snippet that no scope has, or gives nothing. */
function brokenReports(state: AppState, name: string): string {
  const reports = reportsWith(state, name)
  return reports.length === 0 || findByName(state.queries.snippets, name) !== null
    ? ""
    : ` ${reports.join(", ")} still ${reports.length === 1 ? "uses" : "use"} ${visible(name)}: edit the blocks.`
}

/** Says that a report is open, here or in another connection, or gives null. */
function openMessage(app: App, { scope, name }: ScopedRef): string | null {
  const ids: number[] = []
  app.everyWorkspace(({ id, state }) => {
    const { opened } = state.report
    if (opened?.scope === scope && opened.name === name) {
      ids.push(id)
    }
  })
  const [called, first] = [visible(name), ids.at(0)]
  if (first === undefined) {
    return null
  }
  if (first === app.id) {
    return `${called} is open. Close the report first.`
  }
  const behind = app.state.connections.items.find(({ id }) => id === first)
  return `${called} is open on ${behind?.name ?? "another connection"}. Close the report there first.`
}

/** The texts of a snippet that are open: each connection can have one. */
function openTexts(app: App, { scope, name }: ScopedRef): EditorState[] {
  const texts: EditorState[] = []
  app.everyWorkspace(({ state }) => {
    const buffer = bufferOf(state, { kind: "snippet", scope, name })
    if (buffer !== null) {
      texts.push(contentOf(state, buffer).editor)
    }
  })
  return texts
}

/** The snippet or the report under the cursor, unless something prevents changing its file. */
function changeable(app: App): QueryEntry | null {
  const { state } = app
  const entry = currentEntry(state)
  if (entry === null) {
    return null
  }
  const { kind, scope, name } = entry
  if (kind === "folder") {
    notify(state, "A folder is only the path of its snippets. Rename or delete them one by one.")
    return null
  }
  const message = kind === "report" ? openMessage(app, { scope, name }) : null
  if (message !== null) {
    notify(state, message, "warning")
    return null
  }
  return entry
}

/** Asks for another name for the snippet or the report under the cursor, and gives it. */
export async function renameEntry(app: App): Promise<void> {
  const { state, services } = app
  const entry = changeable(app)
  if (entry === null) {
    return
  }
  const { scope, name } = entry
  const kind = entry.kind === "report" ? "report" : "snippet"
  const from: ScopedRef = { scope, name }
  let typed = name
  let note: FormNote | null = null
  for (;;) {
    const values = await form(app, {
      title: `Rename ${visible(name)}`,
      message: kind === "snippet" ? "Its folders are a part of its name: sales/revenue." : "",
      fields: [
        {
          name: "name",
          label: "Name",
          value: typed,
          required: true,
          validate: (value) =>
            value.trim() !== name && hasName(state, kind, scope, value.trim())
              ? "This name is already used there."
              : null,
        },
      ],
      note,
    })
    if (values === null) {
      return
    }
    typed = (values.name ?? "").trim()
    note = null
    if (typed === name) {
      return
    }
    try {
      if (!(await acceptsTwin(app, kind, scope, typed))) {
        continue
      }
      if (kind === "snippet") {
        await services.config.snippets.rename(from, typed)
      } else {
        await services.config.reports.rename(from, typed)
      }
    } catch (error) {
      note = { level: "error", text: `The ${kind} was not renamed. ${sentence(error)}` }
      continue
    }
    if (kind === "snippet") {
      const renamed = typed
      app.everyWorkspace(({ state: own }) => {
        const buffer = bufferOf(own, { kind: "snippet", scope, name })
        if (buffer !== null) {
          setOpen(own, buffer.id, { kind: "snippet", scope, name: renamed })
        }
      })
    }
    await loadQueries(app, idOf(kind, scope, typed))
    const broken = kind === "snippet" ? brokenReports(state, name) : ""
    const message = `${visible(name)} is now ${visible(typed)}.${broken}`
    notify(state, message, broken === "" ? "success" : "warning")
    return
  }
}

/** Deletes the file of the snippet or of the report under the cursor. Asks first. */
export async function deleteEntry(app: App): Promise<void> {
  const { state, services } = app
  const { config } = services
  const entry = changeable(app)
  if (entry === null) {
    return
  }
  const { scope, name, hidesOther } = entry
  const kind = entry.kind === "report" ? "report" : "snippet"
  const texts = kind === "snippet" ? openTexts(app, { scope, name }) : []
  const place = describeScope(config.directories, scope)
  const { folder, extension } = kind === "report" ? reportFiles : snippetFiles
  const file = `${folder}/${visible(name)}${extension}`
  const sentences = [`The file ${file} will be deleted from ${place}.`]
  if (hidesOther) {
    sentences.push("The one of your home directory will be listed in its place.")
  } else if (kind === "snippet") {
    const reports = reportsWith(state, name)
    if (reports.length > 0) {
      sentences.push(`It is used by ${reports.join(", ")}.`)
    }
  }
  if (texts.length > 0) {
    const typed = texts.some(isModified) ? ", with what you typed" : ""
    sentences.push(`Its text stays open as a scratch query${typed}.`)
  }
  const accepted = await confirm(app, {
    title: `Delete ${visible(name)}`,
    message: sentences.join(" "),
    yes: "Delete",
    danger: true,
  })
  if (!accepted) {
    return
  }
  const ref: ScopedRef = { scope, name }
  if (kind === "snippet") {
    await config.snippets.remove(ref)
    app.everyWorkspace(({ state: own }) => forgetSnippet(own, scope, name))
  } else {
    await config.reports.remove(ref)
  }
  await loadQueries(app)
  notify(state, `The ${kind} ${visible(name)} is deleted.`, "success")
}
