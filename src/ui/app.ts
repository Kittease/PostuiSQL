import { type ColorDepth, type Frame, type Key, paint, type Rect, widthOf } from "tui"
import {
  type ConfigProblem,
  isCancelled,
  type Loaded,
  type Services,
  type Settings,
  type ThemeName,
  withThemeName,
} from "../core/index.ts"
import { features as registeredFeatures } from "../generated/features.ts"
import { actionSets } from "./action-sets.ts"
import { notify } from "./actions.ts"
import { busyLine, spinnerInterval } from "./busy.ts"
import { explainError, guardEdits } from "./capability.ts"
import { editLine } from "./command-line/line.ts"
import { createCommands, parseCommand, textsOf } from "./command-line/registry.ts"
import { commandSets } from "./command-sets.ts"
import { drawDialog } from "./components/dialog-view.ts"
import type { Area } from "./draw.ts"
import { editorOptions } from "./editor/editor.actions.ts"
import { dialectOf } from "./engine.ts"
import { featureInFront, focusOf, isTypingCommand, modeOf } from "./focus.ts"
import { answerInHelp } from "./help.ts"
import { hintLine } from "./hints.ts"
import { type Context, createKeymap, isTyping } from "./keymap/keymap.ts"
import { typedText } from "./keymap/keys.ts"
import { applyKeyOverrides } from "./keymap/remap.ts"
import { drawPanelFrame, drawTooSmall, type Layout, layoutOf, mostMessageRows } from "./layout.ts"
import { endSearch, typeSearch } from "./list.actions.ts"
import { createPointer } from "./mouse.ts"
import { createNotificationTimer } from "./notifications.ts"
import type { ActionSet, App, CommandSet, Feature, PanelArea, PanelInput } from "./panel.ts"
import { chosenLayout, hiddenPanels } from "./panel-sizes/arrangement.ts"
import { contentRowsOf, panels } from "./panels/index.ts"
import { drawAscii, drawColorless } from "./plain-cells.ts"
import { StandardInput, StandardOutput } from "./standard-streams.ts"
import { type AppState, createState } from "./state.ts"
import { drawHints, drawMessage, drawPrompt, drawStatus, messageLines } from "./status.ts"
import { openTerminal, type TerminalAppOptions } from "./terminal.ts"
import { componentTheme } from "./theme.ts"
import { themeOf } from "./theme-settings.ts"

/** What the app needs from the terminal, or from the screen of a test. */
export interface Host {
  redraw: () => void
  stop: () => void
  /** Gives the terminal back while `work` runs, then draws again. */
  lend: (work: () => Promise<void>) => Promise<void>
}

/** The app before it has a screen. Pass `view` and `keys` to tui, then call `start`. */
export interface AppShell extends App {
  /** What was wrong in the settings and has been ignored. */
  readonly problems: readonly ConfigProblem[]
  view: (frame: Frame) => void
  /** Takes the keys no component took. Returns whether the key did something. */
  keys: (key: Key) => boolean
  /** Whether the next key is typed in a text. */
  typing: () => boolean
  /** Connects the app to its screen and loads what the panels show. */
  start: (host: Host) => void
  /** Disconnects the app from its screen: work that ends later no longer draws. */
  detach: () => void
  /** Whether an effect is running, and does not wait for the user to answer a dialog. */
  busy: () => boolean
  /** Resolves when no effect is running, or when a dialog waits for the user. */
  idle: () => Promise<void>
}

/** The columns of the hint line that what is running leaves for the pinned hints. */
const roomForHints = 24

/** The component that reads its own keys, when the next key is for it. */
function inputOf(state: AppState, features: readonly Feature[]): PanelInput | undefined {
  const input = featureInFront(state, features)?.input
  if (input !== undefined) {
    return input
  }
  const { modal = false } = focusOf(state, panels, features)
  return modal ? undefined : panels.find((panel) => panel.id === state.focus)?.input
}

/** The keys typed so far of a sequence that is not complete, wherever they are kept. */
function pendingKeys({ state, keymap }: App, features: readonly Feature[]): string {
  return keymap.pending() || (inputOf(state, features)?.pending(state) ?? "")
}

/** What is typed on the last line of the screen. */
interface Prompt {
  readonly before: string
  /** What is after the cursor. */
  readonly after: string
  /** What the command still needs. */
  readonly hint: string
}

/** What is typed in place of the hints: a command, or the search of a component. */
function promptOf({ state, commands }: App, features: readonly Feature[]): Prompt | null {
  const { typed } = state.commandLine
  if (typed === null || !isTypingCommand(state)) {
    const before = inputOf(state, features)?.prompt(state) ?? null
    return before === null ? null : { before, after: "", hint: "" }
  }
  const { text, cursor } = typed
  const { name, argument } = parseCommand(text)
  const known = state.commandLine.typed?.commands ?? commands
  const command = argument === "" ? known.find(name) : undefined
  const expected = command === undefined ? null : textsOf(command).argument
  const space = text.endsWith(" ") ? "" : " "
  return {
    before: `:${text.slice(0, cursor)}`,
    after: text.slice(cursor),
    hint: expected === null ? "" : space + expected,
  }
}

/**
 * The screen without the rows of a long message: what is drawn over the panels leaves the two lines
 * at the bottom of it visible, and so does not cover the message.
 */
function aboveMessage(layout: Layout | null, { x, y, columns, rows }: Rect): Rect {
  return { x, y, columns, rows: rows - (layout?.message.rows ?? 0) }
}

/** Draws the whole screen from the state. Returns where it is, or null when it is too small. */
function drawApp(
  frame: Frame,
  app: App,
  features: readonly Feature[],
  onDialogKey: (key: Key) => boolean,
): Layout | null {
  const { state, keymap } = app
  const { theme } = state
  frame.cursor = null
  frame.theme = componentTheme(theme)
  frame.mouse = state.settings.ui.mouse
  paint(frame, frame.rect, { bg: theme.background, fg: theme.text })
  const screen: Area = { frame, theme, rect: frame.rect }
  const focus = focusOf(state, panels, features)
  const mode = modeOf(state, panels, features)
  const { columns: width, rows: height } = frame.rect
  const message = messageLines(state, mode, width - 2, mostMessageRows(height))
  const layout = layoutOf(frame.rect, {
    focus: state.focus,
    recent: state.recentPanels,
    expanded: state.lastSidebar,
    zoomed: state.zoomed,
    hidden: hiddenPanels(state),
    layout: chosenLayout(state),
    messageRows: message.length,
    contentRows: (id) => contentRowsOf(state, id),
  })
  if (layout === null) {
    drawTooSmall(screen)
    return null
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
  drawMessage({ frame, theme, rect: layout.message }, state, message)
  const isApart = message.length > 0
  drawStatus(
    { frame, theme, rect: layout.status },
    state,
    mode,
    pendingKeys(app, features),
    isApart,
  )
  const { columns } = layout.hints
  const now = app.services.clock.now()
  const running = busyLine(state, now, keymap, mode, focus, columns - roomForHints)
  const room = running === "" ? columns : columns - widthOf(running) - 2
  const prompt = promptOf(app, features)
  const hints = prompt === null ? hintLine(keymap, mode, focus, room) : ""
  drawHints({ frame, theme, rect: layout.hints }, hints, running)
  if (prompt !== null) {
    const { x, y, rows } = layout.hints
    drawPrompt(
      { frame, theme, rect: { x, y, columns: room, rows } },
      prompt.before,
      prompt.after,
      prompt.hint,
    )
  }
  const above = aboveMessage(layout, frame.rect)
  for (const feature of features) {
    feature.draw?.({ frame, theme, rect: above }, app)
  }
  // A question has all the room there is: it goes before a message.
  drawDialog(screen, state, onDialogKey)
  return layout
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
  const keymap = createKeymap()
  const commands = createCommands()
  const state: AppState = createState(
    theme === undefined ? settings.value : withThemeName(settings.value, theme),
    editorOptions(
      services,
      keymap,
      (error) => {
        const reason = error instanceof Error ? error.message : String(error)
        notify(
          state,
          `Copied inside PostuiSQL only. The system clipboard failed: ${reason}`,
          "error",
        )
        host?.redraw()
      },
      () => state.settings.editor.autoPairs,
      () => dialectOf(state),
    ),
  )
  const guards: (() => boolean)[] = []
  let screen: Rect = { x: 0, y: 0, columns: 0, rows: 0 }
  let layout: Layout | null = null
  const running = new Set<Promise<void>>()
  let host: Host | null = null
  let dialogOpened = () => {}
  const notifications = createNotificationTimer(state, services.clock, () => host?.redraw())

  async function perform(effect: () => Promise<void>): Promise<void> {
    try {
      await effect()
    } catch (error) {
      if (!isCancelled(error)) {
        notify(state, explainError(state, error), "error")
      }
    }
    host?.redraw()
  }

  /** Gives a key to the keymap. Returns whether the key did something. */
  function press(key: Key): boolean {
    const mode = modeOf(state, panels, features)
    const { type } = keymap.handle(key, mode, focusOf(state, panels, features))
    if (type === "passthrough" && state.searching !== null) {
      const text = typedText(key)
      typeSearch(state, text)
      return text !== ""
    }
    if (type === "passthrough" && state.commandLine.typed !== null && isTypingCommand(state)) {
      return editLine(state.commandLine.typed, key)
    }
    if (type === "passthrough") {
      const feature = featureInFront(state, features)
      if (feature?.type !== undefined) {
        return feature.type(app, key)
      }
    }
    return type === "handled" || type === "pending" || type === "cancelled"
  }

  /** Gives a key to the component that has the focus, then to the keymap. */
  function takeKey(key: Key): boolean {
    pointer.forget()
    const pending = pendingKeys(app, features)
    // The keymap finishes the sequences it has started, such as Ctrl+w then a direction.
    const input = keymap.pending() === "" ? inputOf(state, features) : undefined
    const left = input === undefined ? [key] : input.handle(app, key)
    let used = left.length === 0
    for (const unused of left) {
      used = press(unused) || used
    }
    if (pendingKeys(app, features) !== pending) {
      // Also when nothing took the key: the status line must not show dropped keys.
      host?.redraw()
    }
    return used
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

  const problems = [...settings.problems, ...themeOf(settings.value).problems]
  const app: AppShell = {
    problems,
    state,
    services,
    keymap,
    commands,
    screen: () => screen,
    redraw: () => host?.redraw(),
    run: (effect) => {
      const work = perform(effect)
      running.add(work)
      void work.then(() => running.delete(work))
    },
    openDialog: (dialog) => {
      if (state.dialogs.length === 0) {
        endSearch(state)
      }
      state.dialogs = [...state.dialogs, dialog]
      // Keys typed for a panel must not go on in the dialog.
      keymap.reset()
      host?.redraw()
      dialogOpened()
    },
    lendTerminal: (work) => (host === null ? work() : host.lend(work)),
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
      for (const feature of features) {
        feature.prepare?.(frame.rect, app)
      }
      layout = drawApp(frame, app, features, takeKey)
      screen = aboveMessage(layout, frame.rect)
      if (colors === "none") {
        drawColorless(frame, state.theme)
      }
      if (state.settings.ui.glyphs === "ascii") {
        drawAscii(frame.cells)
      }
      notifications.follow()
      turnSpinner()
    },
    // A dialog takes its keys as it is drawn. When there is no room to draw it, or before it is
    // drawn, a key must not answer a question that is not on the screen.
    keys: (key) => {
      if (state.dialogs.length > 0) {
        return false
      }
      const inHelp = state.help !== null
      const used = key.mouse === undefined ? takeKey(key) : pointer.take(key.mouse)
      if (inHelp && answerInHelp(app, key, used)) {
        host?.redraw()
      }
      return used
    },
    typing: () => isTyping(modeOf(state, panels, features)),
    start: (connected) => {
      host = connected
      for (const panel of panels) {
        panel.start?.(app)
      }
      for (const feature of features) {
        feature.start?.(app)
      }
    },
    detach: () => {
      host = null
      notifications.stop()
      stopSpinner?.()
      for (const feature of features) {
        feature.stop?.(app)
      }
    },
    busy: () => running.size > 0 && state.dialogs.length === 0,
    idle: async () => {
      while (app.busy()) {
        const asked = new Promise<void>((resolve) => {
          dialogOpened = resolve
        })
        await Promise.race([Promise.all(running), asked])
      }
    },
  }
  const pointer = createPointer({ app, features, layout: () => layout, takeKey })
  for (const actions of sets) {
    for (const action of actions(app)) {
      keymap.register(guardEdits(state, action))
    }
  }
  for (const set of commandsOfApp) {
    for (const command of set(app)) {
      commands.register(command)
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
