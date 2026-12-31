import { type ColorDepth, createTestApp } from "tui"
import { createFakeServices, type FakeServices } from "../../src/core/fakes/index.ts"
import { defaultSettings, type ThemeName } from "../../src/core/index.ts"
import { actionSets } from "../../src/ui/action-sets.ts"
import { type AppShell, createApp } from "../../src/ui/app.ts"
import { commandSets } from "../../src/ui/command-sets.ts"
import type { ActionSet, CommandSet, Feature } from "../../src/ui/panel.ts"
import type { AppState } from "../../src/ui/state.ts"
import { type Theme, themes } from "../../src/ui/theme.ts"

/** The theme of the app when neither the settings nor the test name one. */
export const shownTheme: Theme = themes[defaultSettings.ui.theme]

/** What a test can choose about the app it opens. */
export interface UiTestOptions {
  /** The size of the screen: 80x24 unless given. */
  columns?: number
  rows?: number
  /**
   * Fakes prepared by the test, for instance to delay or fail a call. The app starts with the
   * settings in `config.loadedSettings`.
   */
  services?: FakeServices
  /** The theme to start with, as `--theme` does: that of the settings unless given. */
  theme?: ThemeName
  /** The colours of the terminal: all of them unless given. */
  colors?: ColorDepth
  /** Actions added to those of the app, to test what every action can do. */
  actions?: ActionSet
  /** Actions in place of those of the app, for a test that must not change with each new one. */
  onlyActions?: readonly ActionSet[]
  /** Commands in place of those of the app. With `onlyActions`, there are none unless given. */
  onlyCommands?: readonly CommandSet[]
  /** What features add to the shell, in place of what those of the app do. */
  features?: readonly Feature[]
}

/** The whole app on fakes, on a screen in memory. */
export interface UiTest {
  app: AppShell
  services: FakeServices
  /** The screen itself, for what the other members do not cover: cells, clicks, `find`. */
  terminal: ReturnType<typeof createTestApp>
  /** Presses keys one after the other, by their tui shortcut: `j`, `enter`, `ctrl+w`, `+`. */
  press: (...shortcuts: string[]) => void
  /** Changes the state as an action would, and draws. */
  update: (change: (state: AppState) => void) => void
  /** Lets time pass, and draws. What starts to count when it is drawn needs a second call. */
  advance: (ms: number) => void
  /**
   * Waits until the effects that are running end or open a dialog, those that drawing starts
   * included, such as the rows around the ones in view. Never resolves while a fake is paused.
   */
  settle: () => Promise<void>
  /** The screen as text, one line per row. */
  screen: () => string
  /** How many times the app asked to close. */
  stops: () => number
  /** How many times the app left the terminal to another program. */
  lends: () => number
}

/**
 * Opens the app on fakes. Its effects have started and not ended: await `settle` to see what
 * they loaded.
 *
 * ```ts
 * const ui = openUiTest({ columns: 160, rows: 50 })
 * await ui.settle()
 * ui.press("j", "enter")
 * assert.match(ui.screen(), /shop-staging/)
 * ```
 */
export function openUiTest(options: UiTestOptions = {}): UiTest {
  const {
    columns = 80,
    rows = 24,
    services = createFakeServices(),
    theme,
    colors,
    actions,
    onlyActions = actionSets,
    features,
    onlyCommands = options.onlyActions === undefined ? commandSets : [],
  } = options
  const sets = actions === undefined ? onlyActions : [...onlyActions, actions]
  const app = createApp(
    services,
    theme,
    services.config.loadedSettings,
    sets,
    features,
    onlyCommands,
    colors,
  )
  const terminal = createTestApp({ columns, rows, view: app.view, keys: app.keys })
  let stops = 0
  let lends = 0
  app.start({
    redraw: () => terminal.frame.redraw(),
    stop: () => {
      stops++
    },
    lend: async (work) => {
      lends++
      await work()
    },
  })
  return {
    app,
    services,
    terminal,
    press: (...shortcuts) => {
      for (const shortcut of shortcuts) {
        if (shortcut === "+") {
          // In a shortcut, a plus sign separates the modifiers from the key.
          terminal.type("+")
        } else {
          terminal.press(shortcut)
        }
      }
    },
    update: (change) => {
      change(app.state)
      app.redraw()
      terminal.settle()
    },
    advance: (ms) => {
      services.clock.advance(ms)
      terminal.settle()
    },
    settle: async () => {
      do {
        await app.idle()
        terminal.settle()
      } while (app.busy())
    },
    screen: () => terminal.screen().join("\n"),
    stops: () => stops,
    lends: () => lends,
  }
}
