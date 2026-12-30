import { type Frame, type Key, paint, type Rect, runApp } from "tui"
import { isCancelled, type Services, type ThemeName } from "../core/index.ts"
import { actionSets } from "./action-sets.ts"
import { notify } from "./actions.ts"
import type { Area } from "./draw.ts"
import { focusOf } from "./focus.ts"
import { drawHelp } from "./help.ts"
import { hintLine } from "./hints.ts"
import { createKeymap } from "./keymap/keymap.ts"
import { typedText } from "./keymap/keys.ts"
import { drawPanelFrame, drawTooSmall, layoutOf } from "./layout.ts"
import { typeSearch } from "./list-actions.ts"
import type { App, PanelArea } from "./panel.ts"
import { panels } from "./panels/index.ts"
import { createState } from "./state.ts"
import { drawHints, drawStatus } from "./status.ts"
import { componentTheme } from "./theme.ts"

/** What the app needs from the terminal, or from the screen of a test. */
export interface Host {
  redraw: () => void
  stop: () => void
}

/** The app before it has a screen. Pass `view` and `keys` to tui, then call `start`. */
export interface AppShell extends App {
  view: (frame: Frame) => void
  /** Takes the keys no component took. Returns whether the key did something. */
  keys: (key: Key) => boolean
  /** Connects the app to its screen and loads what the panels show. */
  start: (host: Host) => void
  /** Disconnects the app from its screen: work that ends later no longer draws. */
  detach: () => void
  /** Resolves when no effect is running. */
  idle: () => Promise<void>
}

/** Draws the whole screen from the state. */
function drawApp(frame: Frame, app: App): void {
  const { state, keymap } = app
  const { theme } = state
  frame.cursor = null
  frame.theme = componentTheme(theme)
  paint(frame, frame.rect, { bg: theme.background, fg: theme.text })
  const screen: Area = { frame, theme, rect: frame.rect }
  const layout = layoutOf(frame.rect, {
    focus: state.focus,
    expanded: state.lastSidebar,
    zoomed: state.zoomed,
    contentRows: (id) => panels.find((panel) => panel.id === id)?.contentRows?.(state) ?? 0,
  })
  if (layout === null) {
    drawTooSmall(screen)
    return
  }
  for (const [index, panel] of panels.entries()) {
    const placed = layout.panels.find((candidate) => candidate.id === panel.id)
    if (placed === undefined) {
      continue
    }
    const focused = state.focus === panel.id
    const rect = drawPanelFrame(
      { frame, theme, rect: placed.rect },
      {
        number: index + 1,
        title: panel.title?.(state) ?? panel.name,
        tabs: panel.tabs?.(state) ?? null,
        footer: panel.footer?.(state) ?? "",
        focused,
      },
    )
    const area: PanelArea = { frame, theme, rect, state, focused }
    panel.draw(area)
  }
  drawStatus({ frame, theme, rect: layout.status }, state, keymap.pending())
  const hints = hintLine(keymap, state.mode, focusOf(state, panels), layout.hints.columns)
  drawHints({ frame, theme, rect: layout.hints }, hints)
  if (state.help !== null) {
    drawHelp(screen, app)
  }
}

/** Creates the app on the given services. Nothing runs until `start`. */
export function createApp(services: Services, theme: ThemeName): AppShell {
  const state = createState(theme)
  const keymap = createKeymap()
  const guards: (() => boolean)[] = []
  let screen: Rect = { x: 0, y: 0, columns: 0, rows: 0 }
  const running = new Set<Promise<void>>()
  let host: Host | null = null

  async function perform(effect: () => Promise<void>): Promise<void> {
    try {
      await effect()
    } catch (error) {
      if (!isCancelled(error)) {
        notify(state, error instanceof Error ? error.message : String(error), "error")
      }
    }
    host?.redraw()
  }

  const app: AppShell = {
    state,
    services,
    keymap,
    screen: () => screen,
    redraw: () => host?.redraw(),
    run: (effect) => {
      const work = perform(effect)
      running.add(work)
      void work.then(() => running.delete(work))
    },
    quit: () => {
      // `every` stops at the first guard that refuses.
      if (guards.every((mayQuit) => mayQuit())) {
        app.close()
      } else {
        host?.redraw()
      }
    },
    close: () => host?.stop(),
    guardQuit: (mayQuit) => {
      guards.push(mayQuit)
    },
    view: (frame) => {
      screen = frame.rect
      drawApp(frame, app)
    },
    keys: (key) => {
      const pending = keymap.pending()
      const { type } = keymap.handle(key, state.mode, focusOf(state, panels))
      if (keymap.pending() !== pending) {
        // Also when nothing took the key: the status line must not show dropped keys.
        host?.redraw()
      }
      if (type === "passthrough" && state.searching !== null) {
        const text = typedText(key)
        typeSearch(state, text)
        return text !== ""
      }
      return type === "handled" || type === "pending" || type === "cancelled"
    },
    start: (connected) => {
      host = connected
      for (const panel of panels) {
        panel.start?.(app)
      }
    },
    detach: () => {
      host = null
    },
    idle: async () => {
      while (running.size > 0) {
        await Promise.all(running)
      }
    },
  }
  for (const actions of actionSets) {
    for (const action of actions(app)) {
      keymap.register(action)
    }
  }
  return app
}

/** How the interface is opened. */
export interface UiOptions {
  /** Whether colours are allowed. The terminal may still not have any. */
  color: boolean
  /** The theme to start with. */
  theme: ThemeName
}

/** Runs the interface in the terminal, and resolves when the user leaves it. */
export async function runUi(services: Services, { color, theme }: UiOptions): Promise<void> {
  const app = createApp(services, theme)
  const { view, keys } = app
  const terminal = color ? runApp({ view, keys }) : runApp({ view, keys, colors: "none" })
  app.start({ redraw: () => terminal.redraw(), stop: () => terminal.stop() })
  await terminal.done()
  app.detach()
}
