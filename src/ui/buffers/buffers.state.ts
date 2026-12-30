import type { FormValues } from "../components/dialog.ts"
import type { EditorState } from "../editor/editor.ts"
import type { ExplainState } from "../explain/explain.state.ts"
import type { FilterState } from "../filter/filter.state.ts"
import type { Grid } from "../grid/grid.ts"
import type { RowSource } from "../queue/projection.ts"
import type { RunFailure, StatementResult } from "../run/run.state.ts"
import type { OpenObject, TabId } from "../state.ts"
import type { StructureState } from "../structure/structure.state.ts"

/** What panels 5 and 6 show of a buffer. Each field is the one of the state it comes from. */
export interface BufferContent {
  open: OpenObject | null
  readonly editor: EditorState
  /** The results tab the user chose. */
  tab: TabId
  grid: Grid | null
  sources: readonly RowSource[]
  /** `run.results` and `run.failure`. */
  results: readonly StatementResult[]
  failure: RunFailure | null
  /** `parameters.shown` and `parameters.failed`. */
  shownValues: FormValues
  failedValues: FormValues
  /** How its rows are filtered and sorted, and its statements before that. */
  readonly filter: FilterState
  /** The plan of the last statement that was explained in it. */
  readonly explain: ExplainState
  readonly structure: StructureState
}

/** A table, a snippet or a scratch query that is open, on the screen or not. */
export interface OpenBuffer {
  /** Never used again once the buffer is closed. */
  readonly id: number
  /** Null for the active one: the fields of the state have it. `contentOf` reads either. */
  content: BufferContent | null
}

/** What a table showed before other rows of it took their place, to read them again. */
export interface EarlierRows {
  /** The text of the SQL panel. */
  readonly text: string
  /** The values of its parameters. */
  readonly values: FormValues
  /** The cell under the cursor. */
  readonly row: number
  readonly column: number
}

/** A buffer that was on the screen. */
export interface Jump {
  /** Its id. */
  readonly buffer: number
  /** The rows it had then, or null when it still has them: it is shown as it was left. */
  readonly rows: EarlierRows | null
}

/** The open buffers, and the way back to those shown before. */
export interface BuffersState {
  /** In the order of the strip. There is always one. */
  list: readonly OpenBuffer[]
  /** The id of the one that panels 5 and 6 show. */
  active: number
  /** How many there have been, to number the next one. */
  opened: number
  /** What was shown before the active one, the last one at the end. */
  back: readonly Jump[]
  /** What the user came back from, the next one at the end. */
  forward: readonly Jump[]
}

/** One buffer with nothing in it. The first thing that is opened takes its place. */
export function createBuffersState(): BuffersState {
  return { list: [{ id: 1, content: null }], active: 1, opened: 1, back: [], forward: [] }
}
