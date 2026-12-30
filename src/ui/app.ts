import { type Frame, type Key, matchesShortcut, paint, runApp } from "tui"
import { isCancelled, type Services, type ThemeName } from "../core/index.ts"
import { notify } from "./actions.ts"
import type { Area } from "./draw.ts"
import { drawPanelFrame, drawTooSmall, layoutOf } from "./layout.ts"
import type { App, PanelArea } from "./panel.ts"
import { panels } from "./panels/index.ts"
import { type AppState, createState } from "./state.ts"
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
function drawApp(frame: Frame, state: AppState): void {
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
        title: panel.title(state),
        tabs: panel.tabs?.(state) ?? null,
        footer: panel.footer?.(state) ?? "",
        focused,
      },
    )
    const area: PanelArea = { frame, theme, rect, state, focused }
    panel.draw(area)
  }
  drawStatus({ frame, theme, rect: layout.status }, state)
  drawHints({ frame, theme, rect: layout.hints })
}

/** Creates the app on the given services. Nothing runs until `start`. */
export function createApp(services: Services, theme: ThemeName): AppShell {
  const state = createState(theme)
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
    redraw: () => host?.redraw(),
    run: (effect) => {
      const work = perform(effect)
      running.add(work)
      void work.then(() => running.delete(work))
    },
    quit: () => host?.stop(),
    view: (frame) => drawApp(frame, state),
    // Replaced by the keymap in TSQL-35.
    keys: (key) => {
      if (!matchesShortcut(key, "q")) {
        return false
      }
      app.quit()
      return true
    },
    start: (screen) => {
      host = screen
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
