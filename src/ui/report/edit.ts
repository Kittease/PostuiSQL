// Changing the report that is open: adding, editing, removing and moving its blocks. Each change is
// written in the file first, then shown.
import { sameBlock, sameBlocks, sameParams } from "../../config/report-format.ts"
import {
  findByName,
  type Report,
  type ReportBlock,
  type ReportParam,
  type Snippet,
  visible,
} from "../../core/index.ts"
import { notify } from "../actions.ts"
import { confirm, type FormNote, select } from "../components/dialog.ts"
import { dialectOf } from "../engine.ts"
import type { App } from "../panel.ts"
import { sentence } from "../session.ts"
import { changeWidth, isAlone, moveAcross, moveAlong, type Place } from "./arrange.ts"
import { askBlock, blockOfValues, missingColumn, newBlock, valuesOfBlock } from "./block-form.ts"
import type { BlockState, OpenedReport } from "./report.state.ts"
import { askValues, parametersOf, readFiles, refreshReport, sqlOfBlock } from "./report.ts"

/** What a change makes of a report. */
interface Change {
  readonly blocks: readonly ReportBlock[]
  readonly params: readonly ReportParam[]
  /** Shows it, once it is in the file. */
  readonly show: () => void
}

/**
 * Writes a change in the file, then shows it. Changes are made one by one, in the order they are
 * asked for: `plan` is called when those before are over, and gives null when there is nothing to
 * change any more. Rejects when the change is not in the file. The screen is then as it was.
 */
async function change(app: App, opened: OpenedReport, plan: () => Change | null): Promise<void> {
  const turn = opened.saving.then(async () => {
    const next = plan()
    if (next !== null) {
      await write(app, opened, next)
      opened.params = next.params
      next.show()
    }
  })
  // The next one is made even when this one fails.
  opened.saving = turn.catch(() => {})
  await turn
}

/** Writes the file of a report, unless someone else has changed it since it was opened. */
async function write(app: App, opened: OpenedReport, next: Change): Promise<void> {
  const { reports } = app.services.config
  const { scope, name } = opened
  const { value } = await reports.list()
  const saved = value.find((report) => report.scope === scope && report.name === name)
  if (saved === undefined) {
    throw new Error(
      `The report was not saved: its file is gone, or can no longer be read. Type :report ${visible(name)} to know why.`,
    )
  }
  if (!sameBlocks(saved.blocks, opened.written()) || !sameParams(saved.params, opened.params)) {
    throw new Error(
      `The report was not saved: its file has changed since it was opened. Type :report ${visible(name)} to open it again, then make the change.`,
    )
  }
  const report: Report = {
    scope,
    name,
    // What this screen does not change can have another value by now.
    title: saved.title,
    refreshSeconds: saved.refreshSeconds,
    params: next.params,
    blocks: next.blocks,
  }
  await reports.save(report)
}

/** Moves blocks, or changes their widths. `arrange` gives null when nothing changes. */
function rearrange(
  app: App,
  opened: OpenedReport,
  arrange: (blocks: readonly ReportBlock[], index: number) => readonly Place[] | null,
): void {
  const id = opened.blocks.at(opened.focused)?.id
  app.run(() =>
    change(app, opened, () => {
      const { blocks } = opened
      const index = blocks.findIndex((state) => state.id === id)
      const places = index < 0 ? null : arrange(opened.written(), index)
      if (places === null) {
        return null
      }
      const states: BlockState[] = []
      const moved: ReportBlock[] = []
      for (const { from, row, width } of places) {
        const state = blocks.at(from)
        if (state !== undefined) {
          const { title, source, chart } = state.block
          states.push(state)
          moved.push({ title, source, chart, row, width })
        }
      }
      return {
        blocks: moved,
        params: opened.params,
        show: () => {
          for (const [at, state] of states.entries()) {
            state.block = moved.at(at) ?? state.block
          }
          opened.setBlocks(states)
        },
      }
    }),
  )
}

/** Moves the block under the cursor along its row: to the left when `steps` is negative. */
export function moveInRow(app: App, opened: OpenedReport, steps: number): void {
  rearrange(app, opened, (blocks, index) => moveAlong(blocks, index, steps))
}

/** Moves the block under the cursor to a row below, or above when `steps` is negative. */
export function moveToRow(app: App, opened: OpenedReport, steps: number): void {
  rearrange(app, opened, (blocks, index) => moveAcross(blocks, index, steps))
}

/** Makes the block under the cursor wider, or narrower when `by` is negative. */
export function widenBlock(app: App, opened: OpenedReport, by: number): void {
  const { state } = app
  rearrange(app, opened, (blocks, index) => {
    if (isAlone(blocks, index)) {
      notify(state, "This block is alone in its row, and takes all of it.")
      return null
    }
    const places = changeWidth(blocks, index, by)
    if (places === null) {
      notify(
        state,
        by < 0
          ? "This block cannot be narrower. Make the others of its row wider."
          : "This block cannot be wider. Make the others of its row narrower.",
      )
    }
    return places
  })
}

/** Removes the block under the cursor. Asks first, since nothing brings it back. */
export async function removeBlock(app: App, opened: OpenedReport): Promise<void> {
  const state = opened.blocks.at(opened.focused)
  if (state === undefined) {
    return
  }
  const { id, title, block } = state
  const rest = block.source.kind === "sql" ? "Its SQL is only there." : "Its snippet stays."
  const accepted = await confirm(app, {
    title: "Remove the block",
    message: `${title} will be removed from the report. ${rest}`,
    yes: "Remove",
    danger: true,
  })
  if (!accepted) {
    return
  }
  await change(app, opened, () => {
    const left = opened.blocks.filter((other) => other.id !== id)
    return {
      blocks: left.map((other) => other.block),
      params: opened.params,
      show: () => opened.setBlocks(left),
    }
  })
}

/** Asks for a block, and adds it in a row of its own below the others. */
export async function addBlock(app: App, opened: OpenedReport): Promise<void> {
  const { snippets } = await readFiles(app)
  const names = usableNames(snippets)
  const prefix = "snippet:"
  const picked = await select(app, {
    title: "Add a block",
    message: "What does it run?",
    options: [
      { value: "sql", label: "SQL of its own" },
      ...names.map((name) => {
        const title = findByName(snippets, name)?.title ?? null
        return {
          value: prefix + name,
          label: visible(title === null ? name : `${title} · ${name}`),
        }
      }),
    ],
  })
  if (picked === null) {
    return
  }
  const snippet = picked === "sql" ? null : findByName(snippets, picked.slice(prefix.length))
  await askAndSave(app, opened, newBlock(snippet), null, snippets)
}

/** Asks what to change in the block under the cursor. */
export async function editBlock(app: App, opened: OpenedReport): Promise<void> {
  const state = opened.blocks.at(opened.focused)
  if (state !== undefined) {
    const { snippets } = await readFiles(app)
    await askAndSave(app, opened, state.block, state, snippets)
  }
}

/** The names of the snippets, each once: one of the user is hidden by that of the repository. */
function usableNames(snippets: readonly Snippet[]): string[] {
  return [...new Set(snippets.map(({ name }) => name))]
}

/**
 * Shows the form until the block is saved or the user gives up. It comes back with what was typed
 * when a column is missing, or when the file cannot be written.
 *
 * @param edited the block that the new one replaces, or null to add it.
 */
async function askAndSave(
  app: App,
  opened: OpenedReport,
  start: ReportBlock,
  edited: BlockState | null,
  snippets: readonly Snippet[],
): Promise<void> {
  const { kind } = start.source
  let values = valuesOfBlock(start)
  let focus = edited === null && kind === "snippet" ? "type" : kind
  let note: FormNote | null = null
  for (;;) {
    const answer = await askBlock(app, {
      title: edited === null ? "New block" : `Edit ${edited.title}`,
      values,
      source: kind,
      snippets: usableNames(snippets),
      focus,
      note,
    })
    if (answer === null) {
      return
    }
    values = answer
    const block = blockOfValues(answer, start)
    const missing = missingColumn(block)
    if (missing !== null) {
      focus = missing.field
      note = { level: "error", text: missing.message }
      continue
    }
    focus = kind
    note = null
    try {
      if (await save(app, opened, block, edited, snippets)) {
        return
      }
    } catch (error) {
      note = { level: "error", text: sentence(error) }
    }
  }
}

/**
 * Asks for the parameters that are new to the report, then writes the block and runs it. Returns
 * false when the user cancels.
 */
async function save(
  app: App,
  opened: OpenedReport,
  block: ReportBlock,
  edited: BlockState | null,
  snippets: readonly Snippet[],
): Promise<boolean> {
  const asked = parametersOf([block], opened.params, snippets, dialectOf(app.state)).filter(
    ({ name }) => !opened.values.has(name),
  )
  const given = await askValues(
    app,
    opened.title,
    asked,
    "The report keeps these values in its file, and starts with them.",
  )
  if (given === null) {
    return false
  }
  // A value that a snippet already gives is not repeated in the report.
  const typed = asked.flatMap(({ name, value }): ReportParam[] => {
    const next = given.get(name) ?? ""
    return next === value ? [] : [{ name, value: next }]
  })
  const params = [
    ...opened.params.filter(({ name }) => !typed.some((param) => param.name === name)),
    ...typed,
  ]
  const { title, source, chart } = block
  const added = opened.newBlock(block, sqlOfBlock(block, snippets))
  await change(app, opened, () => {
    const { blocks } = opened
    // Its place is that of now: it can have moved since the form was opened.
    const before = blocks.find(({ id }) => id === edited?.id)?.block
    const last = blocks.reduce((most, other) => Math.max(most, other.block.row), 0)
    const row = before?.row ?? last + 1
    const width = before?.width ?? 1
    added.block = { title, source, chart, row, width }
    const next =
      before === undefined
        ? [...blocks, added]
        : blocks.map((other) => (other.id === edited?.id ? added : other))
    return {
      blocks: next.map((state) => state.block),
      params,
      show: () => {
        opened.values = new Map([...opened.values, ...given])
        opened.setBlocks(next)
        opened.focused = next.findIndex(({ id }) => id === added.id)
      },
    }
  })
  const isKept =
    edited !== null &&
    edited.activity === "idle" &&
    edited.sql === added.sql &&
    isSameChart(edited.block, added.block)
  if (isKept) {
    // Only its title is another one: what its query gave still counts.
    const { chart: shown, error, cut } = edited
    added.chart = shown
    added.error = error
    added.cut = cut
  }
  if (!opened.ended && added.chart === null) {
    refreshReport(app, opened, added)
  }
  return true
}

/** Whether two blocks draw the same rows in the same way, whatever their titles. */
function isSameChart(a: ReportBlock, b: ReportBlock): boolean {
  const { source, chart, row, width } = a
  return sameBlock({ title: b.title, source, chart, row, width }, b)
}
