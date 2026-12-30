import { type Frame, type Key, paint, type Rect, runApp, widthOf } from "tui"
import {
  type ConfigProblem,
  isCancelled,
  type Loaded,
  type Services,
  type Settings,
  type ThemeName,
} from "../core/index.ts"
import { actionSets } from "./action-sets.ts"
import { notify } from "./actions.ts"
import { busyLine, spinnerInterval } from "./busy.ts"
import type { Area } from "./draw.ts"
import { editorOptions } from "./editor/actions.ts"
import { focusOf } from "./focus.ts"
import { drawHelp } from "./help.ts"
import { hintLine } from "./hints.ts"
import { type Context, createKeymap } from "./keymap/keymap.ts"
import { typedText } from "./keymap/keys.ts"
import { applyKeyOverrides } from "./keymap/remap.ts"
import { drawPanelFrame, drawTooSmall, layoutOf } from "./layout.ts"
import { typeSearch } from "./list-actions.ts"
import { createNotificationTimer } from "./notifications.ts"
import type { ActionSet, App, PanelArea, PanelInput } from "./panel.ts"
import { panels } from "./panels/index.ts"
import { type AppState, createState } from "./state.ts"
import { drawHints, drawPrompt, drawStatus } from "./status.ts"
import { componentTheme } from "./theme.ts"

/** What the app needs from the terminal, or from the screen of a test. */
export interface Host {
  redraw: () => void
  stop: () => void
}

/** The app before it has a screen. Pass `view` and `keys` to tui, then call `start`. */
export interface AppShell extends App {
  /** What was wrong in the settings and has been ignored. */
  readonly problems: readonly ConfigProblem[]
  view: (frame: Frame) => void
  /** Takes the keys no component took. Returns whether the key did something. */
  keys: (key: Key) => boolean
  /** Connects the app to its screen and loads what the panels show. */
  start: (host: Host) => void
  /** Disconnects the app from its screen: work that ends later no longer draws. */
  detach: () => void
  /** Whether an effect is running. */
  busy: () => boolean
  /** Resolves when no effect is running. */
  idle: () => Promise<void>
}

/** The columns of the hint line that what is running leaves for the pinned hints. */
const roomForHints = 24

/** The component that reads its own keys, when the next key is for it. */
function inputOf(state: AppState): PanelInput | undefined {
  const { modal = false } = focusOf(state, panels)
  return modal ? undefined : panels.find((panel) => panel.id === state.focus)?.input
}

/** The keys typed so far of a sequence that is not complete, wherever they are kept. */
function pendingKeys({ state, keymap }: App): string {
  return keymap.pending() || (inputOf(state)?.pending(state) ?? "")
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
  drawStatus({ frame, theme, rect: layout.status }, state, pendingKeys(app))
  const focus = focusOf(state, panels)
  const { columns } = layout.hints
  const now = app.services.clock.now()
  const running = busyLine(state, now, keymap, state.mode, focus, columns - roomForHints)
  const room = running === "" ? columns : columns - widthOf(running) - 2
  const prompt = inputOf(state)?.prompt(state) ?? null
  const hints = prompt === null ? hintLine(keymap, state.mode, focus, room) : ""
  drawHints({ frame, theme, rect: layout.hints }, hints, running)
  if (prompt !== null) {
    const { x, y, rows } = layout.hints
    drawPrompt({ frame, theme, rect: { x, y, columns: room, rows } }, prompt)
  }
  if (state.help !== null) {
    drawHelp(screen, app)
  }
}

/** The warning about the settings. It is short: the whole messages do not fit in the status line. */
function noticeOf(problems: readonly ConfigProblem[]): string {
  return problems.length === 1
    ? "1 problem in config.toml. Quit to read it."
    : `${problems.length} problems in config.toml. Quit to read them.`
}

/**
 * Creates the app on the given services and settings. Nothing runs until `start`.
 *
 * @param sets the actions of the app. Tests add their own to the registered ones.
 */
export function createApp(
  services: Services,
  theme: ThemeName,
  settings: Loaded<Settings>,
  sets: readonly ActionSet[] = actionSets,
): AppShell {
  const keymap = createKeymap()
  const state: AppState = createState(
    theme,
    editorOptions(services, keymap, (error) => {
      const reason = error instanceof Error ? error.message : String(error)
      notify(state, `Copied inside PostuiSQL only. The system clipboard failed: ${reason}`, "error")
      host?.redraw()
    }),
  )
  const guards: (() => boolean)[] = []
  let screen: Rect = { x: 0, y: 0, columns: 0, rows: 0 }
  const running = new Set<Promise<void>>()
  let host: Host | null = null
  const notifications = createNotificationTimer(state, services.clock, () => host?.redraw())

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

  /** Gives a key to the keymap. Returns whether the key did something. */
  function press(key: Key): boolean {
    const { type } = keymap.handle(key, state.mode, focusOf(state, panels))
    if (type === "passthrough" && state.searching !== null) {
      const text = typedText(key)
      typeSearch(state, text)
      return text !== ""
    }
    return type === "handled" || type === "pending" || type === "cancelled"
  }

  let stopSpinner: (() => void) | null = null

  /** Draws again in a moment while something is running, to turn the spinner. */
  function turnSpinner(): void {
    if (state.busy.length > 0 && stopSpinner === null) {
      stopSpinner = services.clock.after(spinnerInterval, () => {
        stopSpinner = null
        host?.redraw()
      })
    }
  }

  const problems = [...settings.problems]
  const app: AppShell = {
    problems,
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
      notifications.follow()
      turnSpinner()
    },
    keys: (key) => {
      const pending = pendingKeys(app)
      // The keymap finishes the sequences it has started, such as Ctrl+w then a direction.
      const input = keymap.pending() === "" ? inputOf(state) : undefined
      const left = input === undefined ? [key] : input.handle(app, key)
      let used = left.length === 0
      for (const unused of left) {
        used = press(unused) || used
      }
      if (pendingKeys(app) !== pending) {
        // Also when nothing took the key: the status line must not show dropped keys.
        host?.redraw()
      }
      return used
    },
    start: (connected) => {
      host = connected
      for (const panel of panels) {
        panel.start?.(app)
      }
    },
    detach: () => {
      host = null
      notifications.stop()
      stopSpinner?.()
    },
    busy: () => running.size > 0,
    idle: async () => {
      while (running.size > 0) {
        await Promise.all(running)
      }
    },
  }
  for (const actions of sets) {
    for (const action of actions(app)) {
      keymap.register(action)
    }
  }
  const places = panels.map((panel): Context => `panel:${panel.id}`)
  problems.push(...applyKeyOverrides(keymap, settings.value.keys, places))
  if (problems.length > 0) {
    notify(state, noticeOf(problems), "warning")
  }
  return app
}

/** How the interface is opened. */
export interface UiOptions {
  /** Whether colours are allowed. The terminal may still not have any. */
  color: boolean
  /** The theme to start with. */
  theme: ThemeName
  /** Writes a line that stays in the terminal once the interface is closed. */
  note: (line: string) => Promise<void>
  /** What to load first, once the interface is there. */
  open?: (app: App) => Promise<void>
}

/** Runs the interface in the terminal, and resolves when the user leaves it. */
export async function runUi(services: Services, options: UiOptions): Promise<void> {
  const { color, theme, note, open } = options
  // Before the first frame, so that no key does anything else than what the user chose.
  const app = createApp(services, theme, await services.config.settings())
  const { view, keys } = app
  for (const problem of app.problems) {
    await note(problem.message)
  }
  const terminal = color ? runApp({ view, keys }) : runApp({ view, keys, colors: "none" })
  app.start({ redraw: () => terminal.redraw(), stop: () => terminal.stop() })
  if (open !== undefined) {
    app.run(() => open(app))
  }
  await terminal.done()
  app.detach()
}
