// The shell: the screen, the keys, the mouse and the timers. It alone knows which workspace is on the
// screen, so only `app.ts` may import it: test/boundary.test.ts refuses any other.
import { type ColorDepth, type Frame, type Key, paint, type Rect, widthOf } from "tui"
import type { Services } from "../core/index.ts"
import { busyLine, spinnerInterval } from "./busy.ts"
import { editLine } from "./command-line/line.ts"
import { parseCommand, textsOf } from "./command-line/registry.ts"
import { drawDialog } from "./components/dialog-view.ts"
import type { Area } from "./draw.ts"
import { featureInFront, focusOf, isTypingCommand, modeOf } from "./focus.ts"
import { answerInHelp } from "./help.ts"
import { hintLine } from "./hints.ts"
import { isTyping } from "./keymap/keymap.ts"
import { typedText } from "./keymap/keys.ts"
import { drawPanelFrame, drawTooSmall, type Layout, layoutOf, mostMessageRows } from "./layout.ts"
import { typeSearch } from "./list.actions.ts"
import { createPointer } from "./mouse.ts"
import { createNotificationTimer } from "./notifications.ts"
import type { App, Feature, PanelArea, PanelInput } from "./panel.ts"
import { chosenLayout, hiddenPanels } from "./panel-sizes/arrangement.ts"
import { contentRowsOf, panels } from "./panels/index.ts"
import { drawAscii, drawColorless } from "./plain-cells.ts"
import type { AppState } from "./state.ts"
import { drawHints, drawMessage, drawPrompt, drawStatus, messageLines } from "./status.ts"
import { componentTheme } from "./theme.ts"
import type { Workspace, WorkspaceHost } from "./workspace.ts"

/** What the app needs from the terminal, or from the screen of a test. */
export interface Host {
  redraw: () => void
  stop: () => void
  /** Gives the terminal back while `work` runs, then draws again. */
  lend: (work: () => Promise<void>) => Promise<void>
}

/** What is between the terminal and the workspace. Pass `view` and `keys` to tui, then call `start`. */
export interface Shell {
  /** The workspace on the screen. */
  readonly workspace: Workspace
  view: (frame: Frame) => void
  /** Takes the keys no component took. Returns whether the key did something. */
  keys: (key: Key) => boolean
  /** Whether the next key is typed in a text. */
  typing: () => boolean
  /** Connects the app to its screen and loads what the panels show. */
  start: (host: Host) => void
  /** Disconnects the app from its screen: work that ends later no longer draws. */
  detach: () => void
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

/**
 * Creates the shell and the workspace that it shows. Nothing runs until `start`.
 *
 * @param features what is added to the shell.
 * @param colors the colours of the terminal.
 * @param openWorkspace creates a workspace that draws, and leaves, through this shell.
 */
export function createShell(
  services: Services,
  features: readonly Feature[],
  colors: ColorDepth,
  openWorkspace: (host: WorkspaceHost) => Workspace,
): Shell {
  const guards: (() => boolean)[] = []
  let screen: Rect = { x: 0, y: 0, columns: 0, rows: 0 }
  let layout: Layout | null = null
  let host: Host | null = null

  const redraw = () => host?.redraw()
  const close = () => host?.stop()

  const workspace = openWorkspace({
    screen: () => screen,
    redraw,
    lendTerminal: (work) => (host === null ? work() : host.lend(work)),
    quit: () => {
      // `every` stops at the first guard that refuses.
      if (guards.every((mayQuit) => mayQuit())) {
        close()
      } else {
        redraw()
      }
    },
    close,
    guardQuit: (mayQuit) => {
      guards.push(mayQuit)
    },
  })
  const { app } = workspace
  const { state, keymap } = app
  const notifications = createNotificationTimer(state, services.clock, redraw)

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
      redraw()
    }
    return used
  }

  const pointer = createPointer({ app, features, layout: () => layout, takeKey })
  let stopSpinner: (() => void) | null = null

  /** Draws again in a moment while something is running, to turn the spinner. */
  function turnSpinner(): void {
    if (state.busy.length > 0 && stopSpinner === null) {
      stopSpinner = services.clock.after(spinnerInterval, () => {
        stopSpinner = null
        redraw()
      })
    }
  }

  return {
    workspace,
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
        redraw()
      }
      return used
    },
    typing: () => isTyping(modeOf(state, panels, features)),
    start: (connected) => {
      host = connected
      for (const panel of panels) {
        panel.open?.(app)
      }
      for (const feature of features) {
        feature.open?.(app)
      }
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
      for (const panel of panels) {
        panel.close?.(app)
      }
      for (const feature of features) {
        feature.close?.(app)
      }
    },
  }
}
