// The layouts with a name, from `[layout]` in `config.toml`: the key and the command that go to one.
import {
  isLayoutName,
  isSameLayout,
  type PanelLayout,
  PanelLayoutError,
  parsePanelLayout,
  writePanelLayout,
} from "../../core/index.ts"
import { notify } from "../actions.ts"
import { unquoted } from "../command-line/registry.ts"
import type { App } from "../panel.ts"
import { shownIn } from "../place-layout.ts"
import type { AppState } from "../state.ts"
import {
  changeLayout,
  chooseLayout,
  chosenLayout,
  currentLayout,
  hiddenPanels,
  namedLayouts,
} from "./arrangement.ts"
import { leaveHiddenPanel } from "./panel-sizes.ts"
import { type LayoutMessage, say } from "./say.ts"

/** Whether a layout would show a panel: a report hides SQL, which can be the only one. */
function showsPanel(state: AppState, layout: PanelLayout): boolean {
  return shownIn(layout, hiddenPanels(state)).length > 0
}

/**
 * Says something about the layout, in place of what was said before: going through several layouts
 * must not leave their names to wait for one another.
 */
function tell(state: AppState, message: string, isTrue: LayoutMessage["isTrue"]): void {
  const { panelSizes } = state
  state.notifications = state.notifications.filter(({ id }) => id !== panelSizes.toldLayout)
  say(state, message, isTrue)
  panelSizes.toldLayout = state.notified
}

/** Whether the layout can change now. Says why when it cannot. */
function canChange({ state }: App): boolean {
  if (state.zoomed) {
    say(
      state,
      "A zoomed panel has all the room. Leave the zoom to change the layout.",
      () => state.zoomed,
    )
  }
  return !state.zoomed
}

/** Whether a layout can be used now. Says why when it cannot. */
function canUse({ state }: App, layout: PanelLayout): boolean {
  if (showsPanel(state, layout)) {
    return true
  }
  say(
    state,
    "This layout only shows SQL, which the report hides. Close the report to use it.",
    () => !showsPanel(state, layout),
  )
  return false
}

/** Goes to a layout by its name, and says how to take back what the user had changed. */
function goTo(app: App, name: string): void {
  const { state } = app
  const changed = state.panelSizes.layout
  chooseLayout(state, name)
  leaveHiddenPanel(app)
  if (changed === null || isSameLayout(changed, chosenLayout(state))) {
    tell(state, `Layout ${name}.`, () => currentLayout(state).name === name)
    return
  }
  tell(
    state,
    `Layout ${name}. :layout ${writePanelLayout(changed)} brings back the one you had.`,
    () => currentLayout(state).name === name && !isSameLayout(changed, chosenLayout(state)),
  )
}

/** The names that can be gone to now, and the one that is used. */
function namesToUse(state: AppState): readonly string[] {
  const { name: current } = currentLayout(state)
  return namedLayouts(state)
    .filter(({ name, layout }) => name === current || showsPanel(state, layout))
    .map(({ name }) => name)
}

/** Goes to the next named layout, or further with a count, and from the last one to the first. */
export function nextLayout(app: App, count: number): void {
  const { state } = app
  if (!canChange(app)) {
    return
  }
  const { name: current } = currentLayout(state)
  const names = namesToUse(state)
  const next = names[(names.indexOf(current) + count) % names.length] ?? current
  if (names.length > 1) {
    goTo(app, next)
  } else {
    tell(
      state,
      "There is no other layout. Add some to [layout] in config.toml.",
      () => namesToUse(state).length < 2,
    )
  }
}

/** Which layout is used, with its line as `config.toml` has it. */
function describeCurrent(state: AppState): string {
  const { name } = currentLayout(state)
  const changed = state.panelSizes.layout === null ? "" : ", changed"
  return `Layout ${name}${changed}: "${writePanelLayout(chosenLayout(state))}"`
}

/** Says which layout is used, until it changes. */
function tellCurrent({ state }: App): void {
  const message = describeCurrent(state)
  tell(state, message, () => describeCurrent(state) === message)
}

function useName(app: App, name: string): void {
  const { state } = app
  const layouts = namedLayouts(state)
  const found = layouts.find((one) => one.name === name)
  if (found === undefined) {
    const names = layouts.map((one) => one.name).join(", ")
    const message = `There is no layout "${name}". Choose one of: ${names}. Or write one, such as 5 | 6.`
    notify(state, message, "error")
  } else if (canUse(app, found.layout)) {
    goTo(app, name)
  }
}

function useLine(app: App, line: string): void {
  const { state } = app
  try {
    const layout = parsePanelLayout(line)
    if (canUse(app, layout)) {
      state.panelSizes.hiddenLists = []
      changeLayout(state, layout)
      leaveHiddenPanel(app)
    }
  } catch (error) {
    if (!(error instanceof PanelLayoutError)) {
      throw error
    }
    notify(state, error.message, "error")
  }
}

/**
 * Follows what was typed after `:layout`: the name of a layout, the line of one that has no name,
 * `reset` to forget what was changed, or nothing to read the line of the one that is used.
 */
export function layoutCommand(app: App, argument: string): void {
  const typed = unquoted(argument)
  if (typed === "") {
    tellCurrent(app)
  } else if (!canChange(app)) {
    return
  } else if (typed === "reset") {
    useName(app, currentLayout(app.state).name)
  } else if (isLayoutName(typed)) {
    useName(app, typed)
  } else {
    useLine(app, typed)
  }
}
