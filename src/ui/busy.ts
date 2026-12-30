// Work that can take long: the hint line says what is running until it ends, and one key cancels it.
import { truncate, widthOf } from "tui"
import { notify } from "./actions.ts"
import type { Action, Focus, Keymap, Mode } from "./keymap/keymap.ts"
import { displayKeys } from "./keymap/keys.ts"
import type { App } from "./panel.ts"
import type { AppState, BusyTask } from "./state.ts"

/** What is running. */
export interface BusyOptions {
  /** What it does, as in `Connecting to shop`. */
  readonly label: string
  /** Whether the user can cancel it. True unless set. Work that ignores its signal must say so. */
  readonly cancellable?: boolean
}

/**
 * Does work that can take long, and says so on the screen until it ends. The key that cancels it
 * aborts the signal: the work is then expected to reject as cancelled, which `app.run` does not
 * report as an error.
 *
 * ```ts
 * app.run(async () => {
 *   const connection = await busy(app, { label: "Connecting to shop" }, (signal) =>
 *     app.services.connections.connect(target, password, { signal }),
 *   )
 * })
 * ```
 */
export async function busy<T>(
  app: App,
  options: BusyOptions,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const { state, services } = app
  const { label, cancellable = true } = options
  const controller = new AbortController()
  state.started++
  const id = state.started
  const cancel = cancellable ? () => controller.abort() : null
  const task: BusyTask = { id, label, since: services.clock.now(), cancel, cancelling: false }
  state.busy = [...state.busy, task]
  app.redraw()
  try {
    return await work(controller.signal)
  } finally {
    state.busy = state.busy.filter((other) => other.id !== id)
    app.redraw()
  }
}

/** Cancels what started last among what can be cancelled. Returns false when there is nothing. */
export function cancelBusy(state: AppState): boolean {
  const task = state.busy.findLast(
    (candidate) => candidate.cancel !== null && !candidate.cancelling,
  )
  if (task === undefined) {
    return false
  }
  state.busy = state.busy.map((other) => ({
    id: other.id,
    label: other.label,
    since: other.since,
    cancel: other.cancel,
    cancelling: other.cancelling || other.id === task.id,
  }))
  task.cancel?.()
  return true
}

const spinner = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]

/** How many milliseconds each image of the spinner is shown. */
export const spinnerInterval = 100

/** Writes a duration: nothing below a second, then `12 s`, then `2 min 05 s`. */
function writeElapsed(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) {
    return seconds < 1 ? "" : ` ${seconds} s`
  }
  return ` ${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, "0")} s`
}

/**
 * What the hint line says while something is running, in at most that many columns: what started
 * last, for how long, how many others there are, and the key that cancels it.
 */
export function busyLine(
  state: AppState,
  now: number,
  keymap: Keymap,
  mode: Mode,
  focus: Focus,
  columns: number,
): string {
  const task = state.busy.at(-1)
  if (task === undefined) {
    return ""
  }
  const elapsed = Math.max(0, now - task.since)
  const image = spinner[Math.floor(elapsed / spinnerInterval) % spinner.length] ?? ""
  const others = state.busy.length === 1 ? "" : ` +${state.busy.length - 1}`
  const mayCancel = state.busy.some(({ cancel, cancelling }) => cancel !== null && !cancelling)
  const binding = keymap.reachable(mode, focus).find(({ action }) => action === cancelAction)
  const key = binding === undefined || !mayCancel ? "" : ` · ${displayKeys(binding.chords)} cancel`
  const end = `${writeElapsed(elapsed)}${others}${key}`
  const label = task.cancelling ? `Cancelling: ${task.label}` : task.label
  return `${image} ${truncate(label, Math.max(0, columns - 2 - widthOf(end)))}${end}`
}

const cancelAction = "busy.cancel"

/** The key that cancels what is running. */
export function busyActions(app: App): readonly Action[] {
  const { state, keymap } = app
  const modes: readonly Mode[] = ["normal", "insert", "visual", "command"]
  return [
    {
      id: cancelAction,
      description: "cancel what is running",
      bindings: [
        { context: "global", keys: "ctrl+c", modes },
        // The help hides the global keys, but not that something is running.
        { context: "component:help", keys: "ctrl+c" },
      ],
      run: () => {
        if (cancelBusy(state)) {
          return
        }
        const quit = keymap.bindings().find(({ action }) => action === "app.quit")
        const how = quit === undefined ? "" : ` Press ${displayKeys(quit.chords)} to quit.`
        notify(
          state,
          state.busy.length > 0
            ? "This cannot be cancelled. Wait for it to end."
            : `Nothing is running.${how}`,
        )
      },
    },
  ]
}
