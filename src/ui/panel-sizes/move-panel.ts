// The keys that move the focused panel in the layout: "Moving panels" in docs/spec.md.
import {
  type PanelLayout,
  type PanelSide,
  type PanelTurn,
  withNextExchanged,
  withPanelAtEdge,
  withPanelBeside,
  withPanelsExchanged,
  withPartsRotated,
} from "../../core/index.ts"
import { notify } from "../actions.ts"
import type { Invocation } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { panelIds } from "../panel-ids.ts"
import { numberOf } from "../place-layout.ts"
import type { PanelId } from "../state.ts"
import {
  bringPanels,
  changeLayout,
  chosenLayout,
  hiddenPanels,
  isAlone,
  isShown,
} from "./arrangement.ts"
import { keysOf } from "./panel-sizes.ts"
import { say } from "./say.ts"

/** The count of a key, which is the number of a panel here. */
type Count = Pick<Invocation, "count" | "counted">

/** Whether the focused panel can move. Says why when it cannot. */
function canMove({ state }: App): boolean {
  const { focus } = state
  if (state.zoomed) {
    say(state, "A zoomed panel has all the room. Leave the zoom to move it.", () => state.zoomed)
    return false
  }
  if (isAlone(state, focus)) {
    say(
      state,
      "This is the only panel shown, so it cannot move. Show another one to move it.",
      () => isAlone(state, focus),
    )
    return false
  }
  return true
}

/** The panel that a count names, to move the focused one next to it. Says why when it cannot be. */
function targetOf(app: App, count: number): PanelId | null {
  const { state } = app
  const target = panelIds[count - 1]
  if (target === undefined) {
    notify(state, `There is no panel ${count}. Each panel has its number, 1 to 6, in its border.`)
    return null
  }
  if (target === state.focus) {
    say(
      state,
      `Panel ${count} is this one. Type the number of another panel.`,
      () => state.focus === target,
    )
    return null
  }
  if (isShown(state, target)) {
    return target
  }
  if (hiddenPanels(state).includes(target)) {
    say(state, `The report hides panel ${count}. Close it to move a panel there.`, () =>
      hiddenPanels(state).includes(target),
    )
    return null
  }
  const keys = keysOf(app, `panel.${target}`)
  say(
    state,
    keys === null
      ? `Panel ${count} is hidden. Show it to move a panel there.`
      : `Panel ${count} is hidden. ${keys} shows it again.`,
    () => !isShown(state, target),
  )
  return null
}

/** Keeps the new layout, with the panels that the focused one was moved to on the screen. */
function keep(app: App, layout: PanelLayout, beside: readonly PanelId[]): void {
  changeLayout(app.state, layout)
  bringPanels(app.state, app.screen(), beside)
}

/**
 * Moves the focused panel to a side of the screen, over its whole height or width. With a count, it
 * goes on that side of the panel with that number, in the room of that one. Says why when it cannot.
 */
export function movePanelTo(app: App, side: PanelSide, { count, counted }: Count): void {
  const { state } = app
  if (!canMove(app)) {
    return
  }
  const [layout, moved] = [chosenLayout(state), numberOf(state.focus)]
  if (!counted) {
    keep(app, withPanelAtEdge(layout, moved, side), [])
    return
  }
  const target = targetOf(app, count)
  if (target !== null) {
    keep(app, withPanelBeside(layout, moved, numberOf(target), side), [target])
  }
}

/** The numbers of the panels that something else than the layout hides. */
function hiddenNumbers({ state }: App): number[] {
  return hiddenPanels(state).map(numberOf)
}

function keepTurn(app: App, turn: PanelTurn | null): void {
  if (turn !== null) {
    const { layout, exchanged } = turn
    keep(
      app,
      layout,
      panelIds.filter((id) => exchanged.includes(numberOf(id))),
    )
  }
}

/**
 * Exchanges the focused panel with the next part of its row or column, or with the one before when it
 * is the last. With a count, it is with the panel of that number. Says why when it cannot.
 */
export function exchangePanel(app: App, { count, counted }: Count): void {
  const { state } = app
  if (!canMove(app)) {
    return
  }
  const [layout, moved] = [chosenLayout(state), numberOf(state.focus)]
  if (!counted) {
    keepTurn(app, withNextExchanged(layout, moved, hiddenNumbers(app)))
    return
  }
  const target = targetOf(app, count)
  if (target !== null) {
    keep(app, withPanelsExchanged(layout, moved, numberOf(target)), [target])
  }
}

/** Rotates the parts of the row or column of the focused panel, or back when `by` is negative. */
export function rotatePanels(app: App, by: number): void {
  const { state } = app
  if (canMove(app)) {
    const layout = chosenLayout(state)
    keepTurn(app, withPartsRotated(layout, numberOf(state.focus), hiddenNumbers(app), by))
  }
}
