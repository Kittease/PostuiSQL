// The report that is open: finding it, asking for its parameters, and running its queries one after
// the other on the connection of the interface.
import { reportFiles } from "../../config/reports.ts"
import { pathOfItem } from "../../config/scoped-files.ts"
import { snippetFiles } from "../../config/snippets.ts"
import {
  type ConfigProblem,
  type Connection,
  findByName,
  type Report,
  type ScopedRef,
  type Snippet,
  snippetSql,
  visible,
} from "../../core/index.ts"
import { namedParameters } from "../../sql/parameters.ts"
import { focusPanel, notify, openObject } from "../actions.ts"
import { busy } from "../busy.ts"
import { chartData } from "../charts/index.ts"
import { type FormField, form, inform, select } from "../components/dialog.ts"
import { mayReplaceStatement } from "../open-table.ts"
import type { App } from "../panel.ts"
import { closeResults } from "../run/run.ts"
import { readBlock } from "./query.ts"
import { type BlockState, closeReport, OpenedReport } from "./report.state.ts"

/** The files as they were when the report was opened. */
interface SavedFiles {
  readonly reports: readonly Report[]
  readonly snippets: readonly Snippet[]
  readonly problems: readonly ConfigProblem[]
}

async function readFiles({ services }: App): Promise<SavedFiles> {
  const reports = await services.config.reports.list()
  const snippets = await services.config.snippets.list()
  return {
    reports: reports.value,
    snippets: snippets.value,
    problems: [...reports.problems, ...snippets.problems],
  }
}

/**
 * Opens a report in place of the SQL and Results panels, and runs its queries. Asks once for the
 * values of its parameters: nothing changes when the user cancels.
 */
export async function openReport(app: App, { scope, name }: ScopedRef): Promise<void> {
  const files = await readFiles(app)
  const report = files.reports.find((one) => one.scope === scope && one.name === name)
  if (report === undefined) {
    throw new Error(missingMessage(app, files, name))
  }
  await showReport(app, report, files)
}

/** Opens the report with that name, the one of the repository first. Without a name, asks which. */
export async function openReportNamed(app: App, name: string): Promise<void> {
  const files = await readFiles(app)
  const wanted = name === "" ? await pickReport(app, files) : name
  if (wanted === null) {
    return
  }
  const report = findByName(files.reports, wanted)
  if (report === null) {
    throw new Error(missingMessage(app, files, wanted))
  }
  await showReport(app, report, files)
}

async function pickReport(app: App, { reports }: SavedFiles): Promise<string | null> {
  // One of the user is hidden by the one of the repository with the same name.
  const usable = reports.filter(({ scope, name }) => findByName(reports, name)?.scope === scope)
  if (usable.length === 0) {
    notify(app.state, "There is no report yet. They are the .toml files of .postuisql/reports.")
    return null
  }
  return select(app, {
    title: "Open a report",
    options: usable.map(({ name, title }) => ({
      value: name,
      label: visible(title === name ? name : `${title} · ${name}`),
    })),
  })
}

/** What is wrong in the files of a report and of the snippets it uses. */
function problemsOf(
  { services }: App,
  { problems }: SavedFiles,
  report: ScopedRef,
  used: string[],
) {
  const { directories } = services.config
  const files = [
    pathOfItem(directories, reportFiles, report.scope, report.name),
    ...used.flatMap((name) => [
      pathOfItem(directories, snippetFiles, "repo", name),
      pathOfItem(directories, snippetFiles, "user", name),
    ]),
  ]
  return problems.filter(({ file }) => files.includes(file))
}

function missingMessage(app: App, files: SavedFiles, name: string): string {
  const [problem] = [
    ...problemsOf(app, files, { scope: "repo", name }, []),
    ...problemsOf(app, files, { scope: "user", name }, []),
  ]
  return problem === undefined
    ? `There is no report "${visible(name)}". Type :report to choose one.`
    : visible(problem.message)
}

/** A parameter of a report, with the value it starts with. */
interface Parameter {
  readonly name: string
  readonly type: string | null
  /** The one of the report, or else of the first snippet that has one, or null. */
  readonly value: string | null
}

/** The parameters of the queries, each once, in the order they are met. */
function parametersOf(report: Report, snippets: readonly Snippet[]): Parameter[] {
  const found: Parameter[] = []
  for (const { source } of report.blocks) {
    const snippet = source.kind === "snippet" ? findByName(snippets, source.name) : null
    const sql = source.kind === "sql" ? source.sql : snippet === null ? "" : snippetSql(snippet)
    for (const name of namedParameters(sql)) {
      const declared = snippet?.params.find((param) => param.name === name)
      const given = report.params.find((param) => param.name === name)
      const at = found.findIndex((parameter) => parameter.name === name)
      const known = found.at(at < 0 ? found.length : at)
      const next: Parameter = {
        name,
        type: known?.type ?? declared?.type ?? null,
        value: given?.value ?? known?.value ?? declared?.defaultValue ?? null,
      }
      if (at < 0) {
        found.push(next)
      } else {
        found[at] = next
      }
    }
  }
  return found
}

/** Asks for the values of the parameters. Gives null when the user cancels. */
async function askValues(
  app: App,
  title: string,
  parameters: readonly Parameter[],
): Promise<Map<string, string> | null> {
  const answer = await form(app, {
    title: `Parameters of ${visible(title)}`,
    fields: parameters.map(
      ({ name, type, value }): FormField => ({
        name,
        label: type === null ? name : `${name} (${visible(type)})`,
        value: value ?? "",
        // An empty text is only meant when the file says so.
        required: value !== "",
      }),
    ),
  })
  if (answer === null) {
    return null
  }
  const values = new Map<string, string>()
  for (const { name } of parameters) {
    values.set(name, answer[name] ?? "")
  }
  return values
}

/** The most problems that are shown in full when a report opens. */
const shownProblems = 3

async function showReport(app: App, report: Report, files: SavedFiles): Promise<void> {
  const { state } = app
  const { snippets } = files
  const values = await askValues(app, report.title, parametersOf(report, snippets))
  if (values === null) {
    return
  }
  const used: string[] = []
  const blocks = report.blocks.map((block, index): BlockState => {
    const { source, title } = block
    let sql: string | null = null
    let fallback = `Block ${index + 1}`
    if (source.kind === "sql") {
      sql = source.sql
    } else {
      used.push(source.name)
      fallback = source.name
      const snippet = findByName(snippets, source.name)
      sql = snippet === null ? null : snippetSql(snippet)
    }
    return {
      block,
      title: visible(title.trim() === "" ? fallback : title.trim()),
      sql,
      activity: "idle",
      chart: null,
      error: null,
      cut: false,
    }
  })
  closeReport(state)
  const opened = new OpenedReport(
    report.name,
    visible(report.title),
    report.refreshSeconds,
    blocks,
    values,
  )
  state.report.opened = opened
  focusPanel(state, "results")
  refreshReport(app, opened)
  const problems = problemsOf(app, files, { scope: report.scope, name: report.name }, used)
  if (problems.length > 0) {
    const shown = problems.slice(0, shownProblems).map(({ message }) => visible(message))
    const left = problems.length - shown.length
    await inform(app, {
      title: `Problems in ${visible(report.name)}`,
      message: [...shown, ...(left > 0 ? [`And ${left} more.`] : [])].join("\n\n"),
    })
  }
}

/** Runs every query of the report again, or tells why it cannot. */
export function refreshReport(app: App, opened: OpenedReport): void {
  const { state } = app
  const { connection } = state.session
  if (opened.stop !== null) {
    notify(state, "The report is already being refreshed.")
  } else if (state.report.refreshing > 0) {
    // The transaction that is open is that of a report that was just closed.
    state.report.again = true
  } else if (connection === null) {
    notify(state, "Not connected. The report runs once you connect to a profile.", "warning")
  } else if (connection.transactionState !== "idle") {
    notify(
      state,
      "A transaction is open, and a report needs its own. Run COMMIT or ROLLBACK, then refresh.",
      "warning",
    )
    schedule(app, opened)
  } else if (opened.blocks.length > 0) {
    startRefresh(app, opened, connection)
  }
}

function startRefresh(app: App, opened: OpenedReport, connection: Connection): void {
  opened.unschedule?.()
  opened.unschedule = null
  const { report, grid } = app.state
  const stopped = new AbortController()
  // The rows that the report hides must not keep the connection busy.
  grid?.stopCounting()
  report.refreshing++
  opened.stop = () => stopped.abort()
  for (const block of opened.blocks) {
    block.activity = "waiting"
  }
  app.run(async () => {
    try {
      await runBlocks(app, opened, connection, stopped)
    } finally {
      opened.stop = null
      report.refreshing--
      for (const block of opened.blocks) {
        block.activity = "idle"
      }
      if (report.again && report.opened !== null) {
        report.again = false
        refreshReport(app, report.opened)
      } else {
        report.again = false
        schedule(app, opened)
      }
    }
  })
}

/** Runs the queries one after the other. One that fails does not stop those after it. */
async function runBlocks(
  app: App,
  opened: OpenedReport,
  connection: Connection,
  stopped: AbortController,
): Promise<void> {
  const { state, services } = app
  const { blocks, title, values } = opened
  const labelOf = (number: number) => `Refreshing ${title}: ${number} of ${blocks.length}`
  let cancelled = false
  await busy(app, { label: labelOf(1) }, async (signal, relabel) => {
    signal.addEventListener("abort", () => {
      cancelled = true
      stopped.abort()
    })
    for (const [index, block] of blocks.entries()) {
      if (stopped.signal.aborted) {
        return
      }
      block.activity = "running"
      relabel(labelOf(index + 1))
      await runBlock(connection, block, values, stopped.signal)
      block.activity = "idle"
    }
  })
  if (!stopped.signal.aborted) {
    opened.refreshedAt = services.clock.now()
  } else if (cancelled && !opened.ended) {
    notify(state, "Cancelled. Refresh the report to run the other queries.")
  }
}

/** Runs one query. What it gave before stays when it is cancelled. */
async function runBlock(
  connection: Connection,
  state: BlockState,
  values: ReadonlyMap<string, string>,
  signal: AbortSignal,
): Promise<void> {
  const { block, sql } = state
  try {
    if (sql === null) {
      const name = block.source.kind === "snippet" ? block.source.name : ""
      throw new Error(
        `There is no usable snippet "${visible(name)}". Check the query of the block.`,
      )
    }
    const { fields, rows, cut } = await readBlock(connection, sql, values, signal)
    if (!signal.aborted) {
      state.chart = chartData(fields, rows, block.chart)
      state.error = null
      state.cut = cut
    }
  } catch (error) {
    // Once stopped, an error is only that of the query that was given up, or of its connection.
    if (signal.aborted) {
      return
    }
    state.chart = null
    state.error = error instanceof Error ? error.message : String(error)
    state.cut = false
  }
}

/** Refreshes the report again later, when its file asks for it. */
function schedule(app: App, opened: OpenedReport): void {
  const { state, services } = app
  opened.unschedule?.()
  opened.unschedule = null
  if (opened.ended || opened.refreshSeconds === null || state.session.connection === null) {
    return
  }
  opened.unschedule = services.clock.after(opened.refreshSeconds * 1000, () => {
    opened.unschedule = null
    const { connection } = state.session
    if (connection === null || state.report.refreshing > 0) {
      return
    }
    // The user did not ask for this one: nothing is said when it has to wait for the next time.
    if (connection.transactionState === "idle") {
      startRefresh(app, opened, connection)
    } else {
      schedule(app, opened)
    }
  })
}

/** Starts the report again on the connection that replaces the one it ran on, if there is one. */
export function followReport(app: App): void {
  const { state } = app
  const { opened } = state.report
  if (opened === null) {
    return
  }
  const connected = state.session.connection !== null
  state.report.again = false
  opened.unschedule?.()
  opened.unschedule = null
  opened.forget()
  if (opened.stop !== null) {
    state.report.again = connected
    opened.stop()
  } else if (connected) {
    refreshReport(app, opened)
  }
}

/** Opens the query of the block under the cursor in the SQL panel, which closes the report. */
export async function openBlock(app: App, opened: OpenedReport): Promise<void> {
  const { state } = app
  const block = opened.blocks.at(opened.focused)
  if (block === undefined) {
    return
  }
  const { title, sql } = block
  if (sql === null) {
    notify(state, "This block has no query to open: its snippet cannot be used.", "warning")
    return
  }
  if (await mayReplaceStatement(app, title)) {
    closeResults(app)
    openObject(state, { kind: "query", title }, sql)
    focusPanel(state, "sql")
  }
}
