// Creating a report: its name and its place, then the empty dashboard.
import { type Report, type Scope, visible } from "../../core/index.ts"
import { notify } from "../actions.ts"
import { confirm, type FormNote, type FormValues, form } from "../components/dialog.ts"
import type { App } from "../panel.ts"
import { describeScope } from "../profiles/profile-form.ts"
import { loadQueries } from "../queries/files.ts"
import { idOf } from "../queries/tree.ts"
import { sentence } from "../session.ts"
import { openReport, readFiles } from "./report.ts"

/**
 * Asks for the name and the scope of a report, creates its file and opens it. The form comes back
 * with what was typed when the file cannot be written, or when the user declines a warning.
 */
export async function createReport(app: App): Promise<void> {
  const { config } = app.services
  const { reports, snippets } = await readFiles(app)
  const profiles = await config.profiles.list()
  // A repository that has nothing yet is not a reason to create a directory in it.
  const isShared =
    reports.some(({ scope }) => scope === "repo") ||
    snippets.some(({ scope }) => scope === "repo") ||
    profiles.value.some(({ scope }) => scope === "repo")
  let values: FormValues | null = null
  let note: FormNote | null = null
  for (;;) {
    values = await askName(app, values, isShared ? "repo" : "user", reports, note)
    if (values === null) {
      return
    }
    const scope: Scope = values.scope === "repo" ? "repo" : "user"
    const name = (values.name ?? "").trim()
    note = null
    try {
      if (!(await acceptsTwin(app, scope, name, reports))) {
        continue
      }
      // It can have been created since the form was opened, and saving would empty it.
      const now = await config.reports.list()
      if (now.value.some((report) => report.scope === scope && report.name === name)) {
        note = { level: "error", text: "A report with this name was created meanwhile." }
        continue
      }
      await config.reports.save({
        scope,
        name,
        title: name,
        refreshSeconds: null,
        params: [],
        blocks: [],
      })
    } catch (error) {
      note = { level: "error", text: `The report was not created. ${sentence(error)}` }
      continue
    }
    await loadQueries(app, idOf("report", scope, name))
    await openReport(app, { scope, name })
    const place = describeScope(config.directories, scope)
    notify(app.state, `${visible(name)} is saved in ${place}. Add its first block.`, "success")
    return
  }
}

function askName(
  app: App,
  values: FormValues | null,
  usual: Scope,
  reports: readonly Report[],
  note: FormNote | null,
): Promise<FormValues | null> {
  const { directories } = app.services.config
  const scopes: readonly Scope[] = directories.repo === null ? ["user"] : ["repo", "user"]
  return form(app, {
    title: "New report",
    fields: [
      {
        name: "name",
        label: "Name",
        value: values?.name ?? "",
        placeholder: "sales-dashboard",
        required: true,
        validate: (name, { scope }) =>
          reports.some((report) => report.scope === scope && report.name === name.trim())
            ? "This name is already used there."
            : null,
      },
      {
        name: "scope",
        label: "Save in",
        kind: "choice",
        value: values?.scope ?? usual,
        options: scopes.map((scope) => ({
          value: scope,
          label: describeScope(directories, scope),
        })),
      },
    ],
    note,
  })
}

/** Warns when the other scope has a report of the same name. Returns whether to go on. */
async function acceptsTwin(
  app: App,
  scope: Scope,
  name: string,
  reports: readonly Report[],
): Promise<boolean> {
  if (!reports.some((report) => report.name === name && report.scope !== scope)) {
    return true
  }
  const [other, hidden] =
    scope === "repo" ? ["Your home directory", "that one"] : ["The repository", "this one"]
  return confirm(app, {
    title: "Two reports with the same name",
    message: `${other} already has a report named ${visible(name)}. The one of the repository wins: :report ${visible(name)} will not open ${hidden}.`,
    yes: "Save anyway",
    no: "Back to the form",
  })
}
