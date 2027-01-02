// The mouse: finds what is under the pointer, on the screen as it was last drawn, and tells it.
import type { Key, KeyName, Mouse } from "tui"
import { focusPanel } from "./actions.ts"
import { goToLine, scrollList } from "./components/list.ts"
import { borderTexts } from "./connection-name.ts"
import { featureInFront, focusOf } from "./focus.ts"
import { contentOf, type Layout, panelAt, tabAt } from "./layout.ts"
import { endSearch } from "./list.actions.ts"
import type { App, Feature, FeatureMouse, PointedCell } from "./panel.ts"
import { panels } from "./panels/index.ts"
import type { PanelId } from "./state.ts"

/** How many rows a turn of the wheel moves. */
const wheelRows = 3

/** The most time between the two clicks of a double click, in milliseconds. */
export const doubleClickMs = 400

/** What the pointer needs from the shell. */
export interface PointerHost {
  readonly app: App
  readonly features: readonly Feature[]
  /** Where the panels are on the screen, or null when they are not on it. */
  readonly layout: () => Layout | null
  /** Gives a key to what has the focus. Returns whether it did something. */
  readonly takeKey: (key: Key) => boolean
}

/** Takes what the mouse does. */
export interface Pointer {
  /** Returns whether it did something. */
  readonly take: (mouse: Mouse) => boolean
  /** Forgets the last click: the next one is not the second of a double click. */
  readonly forget: () => void
}

/** A click that a second one makes a double click. */
interface FirstClick {
  readonly x: number
  readonly y: number
  readonly time: number
  /** The panel that was clicked: a double click is not for another one that got the focus since. */
  readonly panel: PanelId
  /** Does what the double click stands for. Returns whether it did something. */
  readonly again: () => boolean
}

/** The press of a key that has a name, without modifiers. */
function pressOf(name: KeyName): Key {
  return {
    name,
    text: "",
    base: name,
    event: "press",
    ctrl: false,
    alt: false,
    shift: false,
    alone: true,
  }
}

/** Creates what takes the mouse for the panels. Dialogs take theirs as they are drawn. */
export function createPointer({ app, features, layout, takeKey }: PointerHost): Pointer {
  const { state, keymap, services } = app
  let first: FirstClick | null = null

  /** Whether something over the panels, or the command line, takes everything. */
  function isCovered(): boolean {
    return focusOf(state, panels, features).modal === true
  }

  /** The mouse of what covers the panels, or null when it has none. */
  function mouseInFront(): FeatureMouse | null {
    return isCovered() ? (featureInFront(state, features)?.mouse ?? null) : null
  }

  function press(name: KeyName): boolean {
    return takeKey(pressOf(name))
  }

  /** Turns the wheel into the arrows that a terminal sends by itself without the mouse. */
  function pressArrows(distance: number): boolean {
    let used = false
    for (let row = 0; row < Math.abs(distance); row++) {
      used = press(distance < 0 ? "up" : "down") || used
    }
    return used
  }

  function click(x: number, y: number): boolean {
    const before = first
    first = null
    if (state.searching !== null && state.searching.component === undefined) {
      // The search stays on its match, as when a dialog opens. One with a component of its own, such
      // as the history, is in front of the panels instead.
      endSearch(state)
    }
    const over = mouseInFront()
    if (over === null && isCovered()) {
      return false
    }
    const time = services.clock.now()
    const isDouble =
      before !== null &&
      before.x === x &&
      before.y === y &&
      before.panel === state.focus &&
      time - before.time <= doubleClickMs
    if (isDouble) {
      // Not where the pointer is now: the first click may have scrolled the cell away.
      return before.again()
    }
    if (over !== null) {
      const key = over.click(app, x, y)
      first = key === null ? null : { x, y, time, panel: state.focus, again: () => press(key) }
      return true
    }
    if (features.some((feature) => feature.click?.(app) === true)) {
      return true
    }
    const shown = layout()
    const placed = shown === null ? undefined : panelAt(shown, x, y)
    const panel = panels.find(({ id }) => id === placed?.id)
    if (placed === undefined || panel === undefined) {
      return false
    }
    const { rect } = placed
    keymap.reset()
    focusPanel(state, panel.id)
    if (y === rect.y) {
      const { tabs } = borderTexts(panel, state, rect.columns)
      const tab = tabs === null ? null : tabAt(tabs, rect.columns, x - rect.x)
      if (tab !== null) {
        panel.openTab?.(state, tab)
      }
      return true
    }
    const content = contentOf(rect)
    const { columns, rows } = content
    const row = y - content.y
    if (row >= rows) {
      return true
    }
    // The empty columns next to the border count as the ones beside them.
    const column = Math.max(0, Math.min(x - content.x, columns - 1))
    const mouse = panel.mouse?.(state) ?? null
    const list = panel.list?.(state) ?? null
    if (mouse !== null) {
      const at: PointedCell = { column, row, columns, rows }
      const key = mouse.click(app, at)
      const { doubleClick } = mouse
      if (key !== null) {
        first = { x, y, time, panel: panel.id, again: () => press(key) }
      } else if (doubleClick !== undefined) {
        const again = () => {
          doubleClick(app, at)
          return true
        }
        first = { x, y, time, panel: panel.id, again }
      }
    } else if (list !== null) {
      goToLine(list, row)
    }
    return true
  }

  function scroll(x: number, y: number, distance: number): boolean {
    const over = mouseInFront()
    if (over !== null) {
      over.scroll(app, distance)
      return true
    }
    if (isCovered()) {
      return pressArrows(distance)
    }
    const shown = layout()
    const placed = shown === null ? undefined : panelAt(shown, x, y)
    const panel = panels.find(({ id }) => id === placed?.id)
    if (placed === undefined || panel === undefined) {
      return false
    }
    const mouse = panel.mouse?.(state) ?? null
    const list = panel.list?.(state) ?? null
    if (mouse !== null) {
      mouse.scroll(app, distance, contentOf(placed.rect).rows)
    } else if (list !== null) {
      scrollList(list, distance)
    } else {
      return state.focus === panel.id && pressArrows(distance)
    }
    return true
  }

  return {
    take: ({ action, button, x, y }) => {
      // The terminal can still send what it had when the setting changes.
      if (!state.settings.ui.mouse) {
        return false
      }
      if (action === "scroll-up" || action === "scroll-down") {
        first = null
        return scroll(x, y, action === "scroll-up" ? -wheelRows : wheelRows)
      }
      return action === "press" && button === "left" && click(x, y)
    },
    forget: () => {
      first = null
    },
  }
}
