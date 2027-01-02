import type { ColorDepth } from "tui"
import {
  type ConfigProblem,
  type Loaded,
  type Services,
  type Settings,
  type ThemeName,
  withThemeName,
} from "../core/index.ts"
import { features as registeredFeatures } from "../generated/features.ts"
import { createSharedStates } from "../generated/states.ts"
import { actionSets } from "./action-sets.ts"
import { notify } from "./actions.ts"
import { commandSets } from "./command-sets.ts"
import type { ActionSet, App, CommandSet, Feature } from "./panel.ts"
import { createShell, type Shell } from "./shell.ts"
import { StandardInput, StandardOutput } from "./standard-streams.ts"
import { openTerminal, type TerminalAppOptions } from "./terminal.ts"
import { themeOf } from "./theme-settings.ts"
import { createWorkspace } from "./workspace.ts"

/**
 * The app before it has a screen: the shell, and the workspace that it starts with. Pass `view` and
 * `keys` to tui, then call `start`.
 *
 * Its members of `App` are always those of that first workspace, also when another one is on the
 * screen: what was started with it stays there.
 */
export interface AppShell extends App {
  /** What was wrong in the settings and has been ignored. */
  readonly problems: readonly ConfigProblem[]
  view: Shell["view"]
  /** Takes the keys no component took. Returns whether the key did something. */
  keys: Shell["keys"]
  /** Whether the next key is typed in a text. */
  typing: () => boolean
  /** Connects the app to its screen and loads what the panels show. */
  start: Shell["start"]
  /** Disconnects the app from its screen: work that ends later no longer draws. */
  detach: () => void
  /** Whether an effect is running, and does not wait for the user to answer a dialog. */
  busy: () => boolean
  /** Resolves when no effect is running, or when a dialog waits for the user. */
  idle: () => Promise<void>
}

/** The warning about the settings. It is short: the whole messages do not fit in the status line. */
function noticeOf(problems: readonly ConfigProblem[]): string {
  return problems.length === 1
    ? "1 problem in config.toml. Quit to read it."
    : `${problems.length} problems in config.toml. Quit to read them.`
}

/**
 * The theme to start with in place of the one of the settings, if any. Shades of `dark` and `light`
 * look the same in 16 colours, so the theme made for them is used, unless another one is asked for.
 */
function startTheme(asked: ThemeName | undefined, colors: ColorDepth): ThemeName | undefined {
  return asked ?? (colors === "16" || colors === "none" ? "terminal" : undefined)
}

/**
 * Creates the app on the given services and settings. Nothing runs until `start`.
 *
 * @param asked the theme to use in place of the one of the settings, if any.
 * @param sets the actions of the app. Tests add their own to the registered ones.
 * @param features what is added to the shell, likewise.
 * @param commandsOfApp the commands typed after `:`, likewise.
 * @param colors the colours of the terminal.
 */
export function createApp(
  services: Services,
  asked: ThemeName | undefined,
  settings: Loaded<Settings>,
  sets: readonly ActionSet[] = actionSets,
  features: readonly Feature[] = registeredFeatures,
  commandsOfApp: readonly CommandSet[] = commandSets,
  colors: ColorDepth = "truecolor",
): AppShell {
  const theme = startTheme(asked, colors)
  const inForce = theme === undefined ? settings.value : withThemeName(settings.value, theme)
  const shared = createSharedStates()
  const shell = createShell(services, features, colors, (host) =>
    createWorkspace(services, inForce, sets, commandsOfApp, host, shared),
  )
  const { app } = shell.first
  // The keys are wrong in the same way in every workspace: they are told once.
  const problems = [
    ...settings.problems,
    ...themeOf(settings.value).problems,
    ...shell.first.problems,
  ]
  if (problems.length > 0) {
    notify(app.state, noticeOf(problems), "warning")
  }
  return {
    problems,
    id: app.id,
    state: app.state,
    services: app.services,
    keymap: app.keymap,
    commands: app.commands,
    screen: app.screen,
    redraw: app.redraw,
    run: app.run,
    openDialog: app.openDialog,
    lendTerminal: app.lendTerminal,
    quit: app.quit,
    close: app.close,
    guardQuit: app.guardQuit,
    workspaces: app.workspaces,
    isShown: app.isShown,
    everyWorkspace: app.everyWorkspace,
    view: shell.view,
    keys: shell.keys,
    typing: shell.typing,
    start: shell.start,
    detach: shell.detach,
    busy: shell.busy,
    idle: shell.idle,
  }
}

/** How the interface is opened. */
export interface UiOptions {
  /** The colours of the terminal, as `colorDepth` finds them. */
  colors: ColorDepth
  /** The theme to start with, in place of the one of the settings. */
  theme: ThemeName | undefined
  /** Writes a line that stays in the terminal once the interface is closed. */
  note: (line: string) => Promise<void>
  /** What to load first, once the interface is there. */
  open?: (app: App) => Promise<void>
}

/** What the app asks of a terminal. */
export function terminalOptions(
  { view, keys, state }: AppShell,
  input: TerminalAppOptions["input"],
  output: TerminalAppOptions["output"],
  colors: ColorDepth,
): TerminalAppOptions {
  // Clicks and the wheel are enough: a terminal that also sends each move would wake the app for
  // nothing. `drawApp` follows the setting when `:set` changes it.
  const mouse: TerminalAppOptions["mouse"] = state.settings.ui.mouse ? { motion: false } : false
  return { view, keys, input, output, mouse, colors }
}

/** Runs the interface in the terminal, and resolves when the user leaves it. */
export async function runUi(services: Services, options: UiOptions): Promise<void> {
  const { colors, theme, note, open } = options
  // Before the first frame, so that no key does anything else than what the user chose.
  const settings = await services.config.settings()
  const app = createApp(
    services,
    theme,
    settings,
    actionSets,
    registeredFeatures,
    commandSets,
    colors,
  )
  for (const problem of app.problems) {
    await note(problem.message)
  }
  const terminal = openTerminal(
    terminalOptions(app, new StandardInput(app.typing), new StandardOutput(), colors),
  )
  app.start(terminal)
  if (open !== undefined) {
    app.run(() => open(app))
  }
  await terminal.done()
  app.detach()
}
