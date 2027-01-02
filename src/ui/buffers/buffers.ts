// The open buffers. The active one is in the fields of the state that panels 5 and 6 show, so that
// nothing else has to know that there are others: showing another one swaps those fields.
import { type Scope, visible } from "../../core/index.ts"
import { dropCellEditor } from "../cell-editor/cell-editor.ts"
import { createEditor, type EditorState, isModified } from "../editor/editor.ts"
import { Highlighter } from "../editor/highlight.ts"
import type { Vim } from "../editor/vim.ts"
import { dialectOf, engineOfSession } from "../engine.ts"
import { createExplainState } from "../explain/explain.state.ts"
import { createFilterState } from "../filter/filter.state.ts"
import { wasTyped } from "../filter/typed.ts"
import type { Grid } from "../grid/grid.ts"
import type { RowSource } from "../queue/projection.ts"
import { closeReport } from "../report/report.state.ts"
import type { AppState, OpenObject } from "../state.ts"
import { createStructureState } from "../structure/structure.state.ts"
import type { BufferContent, EarlierRows, Jump, OpenBuffer } from "./buffers.state.ts"

/** How many steps `Ctrl+o` can go back. */
const maxJumps = 100

/** What a buffer without a name is called. */
const scratch = "scratch"

/** What a buffer holds, whether it is on the screen or not. */
export function contentOf(state: AppState, buffer: OpenBuffer): BufferContent {
  return buffer.content ?? shownContent(state)
}

function shownContent(state: AppState): BufferContent {
  const { open, editor, tab, grid, sources, run, parameters, filter } = state
  const { explain, structure } = state
  const { results, failure } = run
  const { shown: shownValues, failed: failedValues } = parameters
  return {
    open,
    editor,
    tab,
    grid,
    sources,
    results,
    failure,
    shownValues,
    failedValues,
    filter,
    explain,
    structure,
  }
}

/** The short name of what is open, to draw: that of the table, of the snippet or of the query. */
export function shortNameOf(open: OpenObject | null): string {
  if (open === null) {
    return scratch
  }
  const name =
    open.kind === "table" ? open.relation.name : open.kind === "query" ? open.title : open.name
  return visible(name)
}

/** The name of what is open, to draw, with the schema of a table. */
export function nameOf(open: OpenObject | null): string {
  return open?.kind === "table"
    ? visible(`${open.relation.schema}.${open.relation.name}`)
    : shortNameOf(open)
}

/** Whether both are the same table or the same snippet. Two queries never are. */
function isSame(one: OpenObject | null, other: OpenObject): boolean {
  if (one?.kind === "table" && other.kind === "table") {
    const { schema, name } = other.relation
    return one.relation.schema === schema && one.relation.name === name
  }
  return (
    one?.kind === "snippet" &&
    other.kind === "snippet" &&
    one.scope === other.scope &&
    one.name === other.name
  )
}

/** The buffer of a table or of a snippet, or null when it is not open. */
export function bufferOf(state: AppState, open: OpenObject): OpenBuffer | null {
  return state.buffers.list.find((buffer) => isSame(contentOf(state, buffer).open, open)) ?? null
}

/** Whether a table or a snippet has a buffer. */
export function isBufferOpen(state: AppState, open: OpenObject): boolean {
  return bufferOf(state, open) !== null
}

/** What the buffer with that id holds, or null when it is on the screen: the state has it then. */
export function parkedContent(state: AppState, id: number): BufferContent | null {
  return state.buffers.list.find((buffer) => buffer.id === id)?.content ?? null
}

/**
 * Changes what a buffer is about, on the screen or not. Its text and its rows stay. The jumps forget
 * the earlier rows of a table that it had: going back would put their statement in place of the text.
 */
export function setOpen(state: AppState, id: number, open: OpenObject): void {
  forgetRowsOfJumps(state, id)
  const content = parkedContent(state, id)
  if (content !== null) {
    content.open = open
  } else if (id === state.buffers.active) {
    state.open = open
  }
}

/** Makes a scratch query of a buffer, when what it was about is gone. */
export function makeScratch(state: AppState, id: number): void {
  setOpen(state, id, withOwnTitle(state, { kind: "query", title: scratch }))
}

/** Makes a scratch query of the buffer of a snippet whose file is gone, if it has one. */
export function forgetSnippet(state: AppState, scope: Scope, name: string): void {
  const buffer = bufferOf(state, { kind: "snippet", scope, name })
  if (buffer !== null) {
    makeScratch(state, buffer.id)
  }
}

/** Puts rows in a buffer, which can be behind another one, with the tables they come from. */
export function setRows(
  state: AppState,
  id: number,
  grid: Grid,
  sources: readonly RowSource[],
): void {
  const content = parkedContent(state, id)
  if (content !== null) {
    content.grid = grid
    content.sources = sources
  } else if (id === state.buffers.active) {
    state.grid = grid
    state.sources = sources
  }
}

/** Whether the active buffer has nothing to keep, so that another one can take its place. */
function isUnused(state: AppState): boolean {
  const { open, editor, grid, run, explain } = state
  return (
    open === null &&
    grid === null &&
    run.results.length === 0 &&
    run.failure === null &&
    explain.shown === null &&
    editor.vim.buffer.text === "" &&
    !isModified(editor)
  )
}

/** Gives a query a title that no open one has: `scratch`, then `scratch 2`. */
function withOwnTitle(state: AppState, open: OpenObject): OpenObject {
  if (open.kind !== "query") {
    return open
  }
  const titles = state.buffers.list.map((buffer) => {
    const other = contentOf(state, buffer).open
    return other?.kind === "query" ? other.title : ""
  })
  let title = open.title
  for (let number = 2; titles.includes(title); number++) {
    title = `${open.title} ${number}`
  }
  return { kind: "query", title }
}

/**
 * Shows the buffer of a table or a snippet as it was left, or else a new one that holds `sql`. A
 * query always gets a new one. Returns whether the buffer is new.
 */
export function openBuffer(state: AppState, open: OpenObject, sql: string): boolean {
  closeReport(state)
  const same = bufferOf(state, open)
  if (same !== null) {
    showBuffer(state, same.id)
    return false
  }
  const titled = withOwnTitle(state, open)
  if (isUnused(state)) {
    settle(state)
  } else {
    addBuffer(state)
  }
  state.open = titled
  state.editor = createSqlEditor(state, sql)
  state.tab = "results"
  return true
}

/** Leaves the active buffer for a new one with nothing in it, at the end of the strip. */
function addBuffer(state: AppState): void {
  const { buffers } = state
  rememberActive(state)
  park(state)
  buffers.opened++
  const id = buffers.opened
  buffers.list = [...buffers.list, { id, content: null }]
  buffers.active = id
  showEmpty(state)
}

/** An editor of SQL, with the keys and the register of the others. */
function createSqlEditor(state: AppState, sql: string): EditorState {
  const { session, editor } = state
  return createEditor(sql, editor.options, new Highlighter(() => engineOfSession(session)))
}

function showEmpty(state: AppState): void {
  state.open = null
  state.editor = createSqlEditor(state, "")
  state.tab = "results"
  state.grid = null
  state.sources = []
  state.run.results = []
  state.run.failure = null
  state.parameters.shown = {}
  state.parameters.failed = {}
  state.filter = createFilterState()
  state.explain = createExplainState()
  // The user chose it for the tables to come too.
  const { showsDdl } = state.structure
  state.structure = createStructureState()
  state.structure.showsDdl = showsDdl
}

/** Ends what the user was typing in panels 5 and 6, before they show something else. */
function settle(state: AppState): void {
  state.editor.vim.settle()
  if (state.focus === "sql") {
    state.mode = "normal"
  }
  dropCellEditor(state)
  // Its conditions are those of the rows that go: they must not be applied to other ones.
  state.filterBuilder = null
  const typedInRows = state.focus === "results" && state.searching?.component === undefined
  if (state.searching !== null && typedInRows && state.dialogs.length === 0) {
    // It is typed in the rows that go, and would keep the keys.
    state.searching.accept()
    state.searching = null
  }
}

/**
 * Keeps the content of the active buffer in the buffer itself. Its rows are no longer counted: the
 * connection answers one request at a time, and the next buffer needs it.
 */
function park(state: AppState): void {
  settle(state)
  state.grid?.stopCounting()
  const active = state.buffers.list.find(({ id }) => id === state.buffers.active)
  if (active !== undefined) {
    active.content = shownContent(state)
  }
}

/** Puts a buffer that is not on the screen in the fields of the state. */
function unpark(state: AppState, buffer: OpenBuffer, content: BufferContent): void {
  const { open, editor, tab, grid, sources, results, failure } = content
  const { shownValues, failedValues, filter, explain, structure } = content
  state.open = open
  state.editor = editor
  state.tab = tab
  state.grid = grid
  state.sources = sources
  state.run.results = results
  state.run.failure = failure
  state.parameters.shown = shownValues
  state.parameters.failed = failedValues
  state.filter = filter
  state.explain = explain
  state.structure = structure
  buffer.content = null
  state.buffers.active = buffer.id
}

function jumpTo(buffer: number): Jump {
  return { buffer, rows: null }
}

/** Adds the active buffer to those `Ctrl+o` goes back to. */
export function rememberActive({ buffers }: AppState): void {
  buffers.back = [...buffers.back, jumpTo(buffers.active)].slice(-maxJumps)
  buffers.forward = []
}

/**
 * Makes the jumps to the active buffer remember its rows. Call it before its statement is replaced to
 * show other rows: `Ctrl+o` can then read these again.
 */
export function keepRowsOfJumps(state: AppState): void {
  const { buffers, editor, grid, parameters } = state
  const rows: EarlierRows = {
    text: editor.vim.buffer.text,
    values: parameters.shown,
    row: grid?.row ?? 0,
    column: grid?.column ?? 0,
  }
  const keep = (jump: Jump): Jump =>
    jump.buffer === buffers.active && jump.rows === null ? { buffer: jump.buffer, rows } : jump
  buffers.back = buffers.back.map(keep)
  buffers.forward = buffers.forward.map(keep)
}

/**
 * Swaps the active buffer for another one, and closes a report that hides it. Returns false when
 * that one is not elsewhere.
 */
function swap(state: AppState, id: number): boolean {
  const buffer = state.buffers.list.find((other) => other.id === id)
  if (buffer === undefined || buffer.content === null) {
    return false
  }
  const { content } = buffer
  closeReport(state)
  park(state)
  unpark(state, buffer, content)
  return true
}

/** Shows a buffer as it was left. `jump` then goes back to the one that was on the screen. */
export function showBuffer(state: AppState, id: number): void {
  const { active, back } = state.buffers
  if (swap(state, id)) {
    state.buffers.back = [...back, jumpTo(active)].slice(-maxJumps)
    state.buffers.forward = []
  }
}

/** The editor of the buffer that has a capital mark, which `show` puts on the screen. */
export function editorWithMark(state: AppState, name: string, show: boolean): Vim | undefined {
  for (const buffer of state.buffers.list) {
    const { vim } = contentOf(state, buffer).editor
    if (vim.buffer.mark(name) !== undefined) {
      if (show) {
        showBuffer(state, buffer.id)
      }
      return vim
    }
  }
  return undefined
}

/** Shows the buffer that many places further in the strip, around both ends. */
export function cycleBuffer(state: AppState, step: number): void {
  const { list, active } = state.buffers
  const at = list.findIndex(({ id }) => id === active) + step
  const next = list[((at % list.length) + list.length) % list.length]
  if (next !== undefined) {
    showBuffer(state, next.id)
  }
}

/** Where `jump` goes with the same number of steps, or null when there is nothing that way. */
export function jumpTarget({ buffers }: AppState, steps: number): Jump | null {
  const jumps = steps < 0 ? buffers.back : buffers.forward
  return jumps.at(-Math.min(Math.abs(steps), jumps.length)) ?? null
}

/**
 * Goes back to the buffers shown before, or forward again when `steps` is positive, as far as there
 * are. The buffer is shown as it was left: `walkJumps` also reads the rows of the jump again. Returns
 * false when there is none that way.
 */
export function jump(state: AppState, steps: number): boolean {
  const { buffers } = state
  const target = jumpTarget(state, steps)
  if (target === null) {
    return false
  }
  const { active, back, forward } = buffers
  if (target.buffer !== active && !swap(state, target.buffer)) {
    return false
  }
  const from = steps < 0 ? back : forward
  const at = from.length - Math.min(Math.abs(steps), from.length)
  // Those that are passed are then on the other side, the nearest one at the end.
  const passed = [jumpTo(active), ...from.slice(at + 1).reverse()]
  buffers.back = steps < 0 ? back.slice(0, at) : [...back, ...passed]
  buffers.forward = steps < 0 ? [...forward, ...passed] : forward.slice(0, at)
  return true
}

/** The jumps left once a buffer is gone: none leads to what is shown where it starts. */
function jumpsWithout(jumps: readonly Jump[], gone: number, active: number): Jump[] {
  const left: Jump[] = []
  let next = jumpTo(active)
  // From the nearest one.
  for (const jump of [...jumps].reverse()) {
    const isSameRows = jump.rows === null || jump.rows.text === next.rows?.text
    if (jump.buffer !== gone && (jump.buffer !== next.buffer || !isSameRows)) {
      left.push(jump)
      next = jump
    }
  }
  return left.reverse()
}

/**
 * Takes a buffer out of the strip and gives what it held, whose rows are still to be closed. In
 * place of the active one comes the buffer shown before it, or else its neighbour, or else an empty
 * one. Returns null when the buffer is not there.
 */
export function removeBuffer(state: AppState, id: number): BufferContent | null {
  const { buffers } = state
  const at = buffers.list.findIndex((buffer) => buffer.id === id)
  const buffer = buffers.list.at(at)
  if (at < 0 || buffer === undefined) {
    return null
  }
  const content = contentOf(state, buffer)
  if (id === buffers.active) {
    const before = buffers.back.findLast(({ buffer: other }) => other !== id)?.buffer
    const beside = buffers.list.find((_, index) => index === (at === 0 ? 1 : at - 1))?.id
    const next = before ?? beside
    if (next === undefined || !swap(state, next)) {
      addBuffer(state)
    }
  }
  const { active } = buffers
  buffers.list = buffers.list.filter((other) => other.id !== id)
  buffers.back = jumpsWithout(buffers.back, id, active)
  buffers.forward = jumpsWithout(buffers.forward, id, active)
  return content
}

/**
 * Forgets the tables of a database that is left. The text on the screen stays, and so does what the
 * user typed elsewhere, as scratch queries. The rows must have been closed.
 */
export function leaveTables(state: AppState): void {
  for (const buffer of state.buffers.list) {
    const { content } = buffer
    if (content?.open?.kind === "table") {
      if (wasTyped(content.editor, content.filter, dialectOf(state))) {
        content.open = null
      } else {
        removeBuffer(state, buffer.id)
      }
    }
  }
  if (state.open?.kind === "table") {
    state.open = null
  }
  // The rows that jumps remember were in that database.
  forgetRowsOfJumps(state, null)
}

/** Makes the jumps to a buffer, or to all of them without an id, show it as it is. */
function forgetRowsOfJumps({ buffers }: AppState, id: number | null): void {
  const withoutRows = (jumps: readonly Jump[]) =>
    jumpsWithout(
      jumps.map((jump) => (id === null || jump.buffer === id ? jumpTo(jump.buffer) : jump)),
      0,
      buffers.active,
    )
  buffers.back = withoutRows(buffers.back)
  buffers.forward = withoutRows(buffers.forward)
}
