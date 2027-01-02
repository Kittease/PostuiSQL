// Plays in the app the macros that are long: by turns, so that the screen is drawn and can stop them.
import type { Key } from "tui"
import { notify } from "../actions.ts"
import { busy } from "../busy.ts"
import type { Focus } from "../keymap/keymap.ts"
import { chordOf } from "../keymap/keys.ts"
import type { App } from "../panel.ts"
import type { Vim } from "./vim.ts"

/**
 * The keys that go to the keymap while a macro is played: those of the action that stops it. The others
 * do nothing until it ends.
 */
export function keysWhilePlaying(
  { keymap }: App,
  { mode }: Vim,
  key: Key,
  stop: string,
  focus: Focus,
): readonly Key[] {
  const chord = chordOf(key)
  const stops = keymap
    .reachable(mode, focus)
    .some(({ action, chords }) => action === stop && chords[0] === chord)
  return stops ? [key] : []
}

/** Stops the macro that an editor plays, if any. What it changed stays, and one undo takes it back. */
export function stopPlaying(vim: Vim): void {
  if (vim.playing !== undefined) {
    vim.settle()
  }
}

/** What is added to a title while a macro is recorded, as vim says it. */
export function recordingText({ recording }: Vim): string {
  return recording === undefined ? "" : `recording @${recording}`
}

/**
 * Plays what is left of a macro once its first keys were. It says so on the hint line, where a key
 * cancels it. Does nothing when the macro has ended.
 *
 * @param current gives the editor that plays it: a capital mark leads to that of another buffer.
 * @param follow called after each turn, for what shows the mode of the editor.
 */
export function playOn(app: App, current: () => Vim, follow: () => void): void {
  let vim = current()
  const { playing } = vim
  if (playing === undefined) {
    return
  }
  app.run(() =>
    busy(app, { label: `Playing the macro "${playing}` }, async (signal) => {
      while (vim.playing !== undefined) {
        // Lets the screen be drawn and the keys be read.
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0)
        })
        if (signal.aborted) {
          vim.settle()
        } else {
          vim.playTurn()
        }
        vim = current()
        follow()
        app.redraw()
      }
      if (vim.message !== undefined) {
        notify(app.state, vim.message, "warning")
      }
    }),
  )
}
