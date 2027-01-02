// The shell: the screen, the keys, the mouse, the timers and the list of the workspaces. It alone finds
// the one on the screen, so only `app.ts` may import it: test/boundary.test.ts refuses any other.
import { type ColorDepth, type Frame, type Key, paint, type Rect, widthOf } from "tui"
import type { Services } from "../core/index.ts"
import { busyLine, spinnerInterval } from "./busy.ts"
import { editLine } from "./command-line/line.ts"
import { parseCommand, textsOf } from "./command-line/registry.ts"
import { drawDialog } from "./components/dialog-view.ts"
import type { OpenConnection } from "./connections.state.ts"
import {
  describeWorkspace,
  leaveScreen,
  moveMessages,
  type ToldQuestion,
  takeScreen,
  tellQuestion,
  tellTransaction,
} from "./connections.ts"
import type { Area } from "./draw.ts"
import { featureInFront, focusOf, isTypingCommand, modeOf } from "./focus.ts"
import { answerInHelp } from "./help.ts"
import { hintLine } from "./hints.ts"
import { isTyping } from "./keymap/keymap.ts"
import { typedText } from "./keymap/keys.ts"
import { drawPanelFrame, drawTooSmall, type Layout, layoutOf, mostMessageRows } from "./layout.ts"
import { typeSearch } from "./list.actions.ts"
import { createPointer, type Pointer } from "./mouse.ts"
import { createNotificationTimer, type NotificationTimer } from "./notifications.ts"
import type { App, Feature, PanelArea, PanelInput, Workspaces } from "./panel.ts"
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

/**
 * What is between the terminal and the workspaces. Pass `view` and `keys` to tui, then call `start`.
 * The workspace on the screen is drawn and gets the keys. The others keep what they run.
 */
export interface Shell {
  /** The workspace that the app starts with. */
  readonly first: Workspace
  view: (frame: Frame) => void
  /** Takes the keys no component took. Returns whether the key did something. */
  keys: (key: Key) => boolean
  /** Whether the next key is typed in a text. */
  typing: () => boolean
  /** Connects the app to its screen and loads what the panels show. */
  start: (host: Host) => void
  /** Disconnects the app from its screen: work that ends later no longer draws. */
  detach: () => void
  /** Whether a workspace runs an effect, and does not wait for the user to answer a dialog. */
  busy: () => boolean
  /** Resolves when each workspace has run its effects, or waits for the user. */
  idle: () => Promise<void>
}

/** A workspace, and what the shell keeps for it. */
interface Place {
  readonly id: number
  readonly workspace: Workspace
  /** What it checks before the interface closes. */
  readonly guards: (() => boolean)[]
  readonly pointer: Pointer
  readonly notifications: NotificationTimer
  /** Tells which workspace was on the screen last: the highest one. */
  shownAt: number
  readonly told: ToldQuestion
}

/** Lets the panels and the features follow a workspace that opens. */
function openIn(app: App, features: readonly Feature[]): void {
  for (const panel of panels) {
    panel.open?.(app)
  }
  for (const feature of features) {
    feature.open?.(app)
  }
}

/** Ends what the panels and the features do in a workspace that closes. */
function closeIn(app: App, features: readonly Feature[]): void {
  for (const panel of panels) {
    panel.close?.(app)
  }
  for (const feature of features) {
    feature.close?.(app)
  }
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
 * Creates the shell and the first workspace, which it shows. Nothing runs until `start`.
 *
 * @param features what is added to the shell.
 * @param colors the colours of the terminal.
 * @param createWorkspace creates a workspace that draws, and leaves, through this shell.
 */
export function createShell(
  services: Services,
  features: readonly Feature[],
  colors: ColorDepth,
  createWorkspace: (host: WorkspaceHost) => Workspace,
): Shell {
  let screen: Rect = { x: 0, y: 0, columns: 0, rows: 0 }
  let layout: Layout | null = null
  let host: Host | null = null
  /** How many workspaces were created, to number the next one. */
  let created = 0
  /** How many times another workspace came on the screen. */
  let changes = 0

  const redraw = () => host?.redraw()
  const close = () => host?.stop()

  /** The workspaces, that on the screen first, then in the order in which they were opened. */
  function fromScreen(): readonly Place[] {
    return [shown, ...places.filter(({ id }) => id !== shown.id)]
  }

  function quit(): void {
    // `every` stops at the first guard that refuses.
    if (fromScreen().every(({ guards }) => guards.every((mayQuit) => mayQuit()))) {
      close()
    } else {
      redraw()
    }
  }

  const workspaces: Workspaces = {
    open: () => {
      const place = createPlace()
      places = [...places, place]
      if (host !== null) {
        openIn(place.workspace.app, features)
      }
      show(place)
      return place.workspace.app
    },
    show: (id) => {
      const place = places.find((one) => one.id === id)
      if (place !== undefined) {
        show(place)
      }
    },
    close: (id) => {
      const closed = places.find((one) => one.id === id)
      const left = places.filter((one) => one.id !== id)
      const last = left.toSorted((one, other) => other.shownAt - one.shownAt).at(0)
      if (closed === undefined || last === undefined) {
        return
      }
      places = left
      if (shown.id === id) {
        show(last)
      }
      const { app } = closed.workspace
      closeIn(app, features)
      moveMessages(app.state, shown.workspace.app.state)
      followWorkspaces()
      redraw()
    },
  }

  function createPlace(): Place {
    created++
    const id = created
    const guards: (() => boolean)[] = []
    const workspace = createWorkspace({
      id,
      screen: () => screen,
      redraw,
      lendTerminal: (work) => (host === null ? work() : host.lend(work)),
      quit,
      close,
      guardQuit: (mayQuit) => {
        guards.push(mayQuit)
      },
      workspaces,
      isShown: () => shown.id === id,
      everyWorkspace: (visit) => {
        for (const place of fromScreen()) {
          visit(place.workspace.app)
        }
      },
    })
    const { app } = workspace
    const pointer = createPointer({
      app,
      features,
      layout: () => layout,
      takeKey: (key) => takeKey(place, key),
    })
    const notifications = createNotificationTimer(app.state, services.clock, redraw)
    const told: ToldQuestion = { serial: 0, message: "" }
    const place: Place = { id, workspace, guards, pointer, notifications, shownAt: 0, told }
    return place
  }

  /**
   * Puts a workspace on the screen, as it was left. Only a key of the user may lead here, or the
   * closing of the one that was there.
   */
  function show(place: Place): void {
    if (place.id === shown.id) {
      return
    }
    const from = shown
    const { app } = place.workspace
    leaveScreen(from.workspace.app)
    from.pointer.forget()
    from.notifications.stop()
    shown = place
    changes++
    place.shownAt = changes
    takeScreen(app, from.workspace.app.state, place.told)
    // What is on the screen until the next frame is not this workspace: a click on it does nothing.
    layout = null
    if (places.some(({ id }) => id === from.id)) {
      // Otherwise it is closing, and its transaction with it.
      tellTransaction(from.workspace.app, app.state)
    }
    for (const feature of features) {
      feature.show?.(app)
    }
    followWorkspaces()
    redraw()
  }

  /** Brings the messages of those behind to the screen, and tells every workspace about the others. */
  function followWorkspaces(): void {
    const { state } = shown.workspace.app
    const items: OpenConnection[] = []
    for (const { workspace, told } of places) {
      const { app } = workspace
      const item = describeWorkspace(app, places.length === 1)
      if (item !== null) {
        items.push(item)
      }
      if (!app.isShown()) {
        moveMessages(app.state, state)
        if (item !== null) {
          tellQuestion(app, item, items.length, told, state)
        }
      }
    }
    state.connections.items = items
  }

  /** Gives a key to the keymap of a workspace. Returns whether the key did something. */
  function press(app: App, key: Key): boolean {
    const { state, keymap } = app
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

  /**
   * Gives a key to the component of a workspace that has the focus, then to its keymap. Does nothing
   * once that workspace has left the screen.
   */
  function takeKey({ id, workspace, pointer }: Place, key: Key): boolean {
    if (shown.id !== id) {
      return false
    }
    const { app } = workspace
    const { state, keymap } = app
    pointer.forget()
    const pending = pendingKeys(app, features)
    // The keymap finishes the sequences it has started, such as Ctrl+w then a direction.
    const input = keymap.pending() === "" ? inputOf(state, features) : undefined
    const left = input === undefined ? [key] : input.handle(app, key)
    let used = left.length === 0
    for (const unused of left) {
      // Once a key has shown another workspace, those after it were typed for this one.
      used = (shown.id === id && press(app, unused)) || used
    }
    if (pendingKeys(app, features) !== pending) {
      // Also when nothing took the key: the status line must not show dropped keys.
      redraw()
    }
    return used
  }

  let shown: Place = createPlace()
  let places: readonly Place[] = [shown]
  const first = shown.workspace
  let stopSpinner: (() => void) | null = null

  /** Draws again in a moment while something is running, to turn the spinner. */
  function turnSpinner({ busy }: AppState): void {
    if (busy.length > 0 && stopSpinner === null) {
      stopSpinner = services.clock.after(spinnerInterval, () => {
        stopSpinner = null
        redraw()
      })
    }
  }

  return {
    first,
    view: (frame) => {
      const place = shown
      const { app } = place.workspace
      const { state } = app
      followWorkspaces()
      for (const feature of features) {
        feature.prepare?.(frame.rect, app)
      }
      layout = drawApp(frame, app, features, (key) => takeKey(place, key))
      screen = aboveMessage(layout, frame.rect)
      if (colors === "none") {
        drawColorless(frame, state.theme)
      }
      if (state.settings.ui.glyphs === "ascii") {
        drawAscii(frame.cells)
      }
      place.notifications.follow()
      turnSpinner(state)
    },
    // A dialog takes its keys as it is drawn. When there is no room to draw it, or before it is
    // drawn, a key must not answer a question that is not on the screen.
    keys: (key) => {
      const place = shown
      const { app } = place.workspace
      const { state } = app
      if (state.dialogs.length > 0) {
        return false
      }
      const inHelp = state.help !== null
      const used = key.mouse === undefined ? takeKey(place, key) : place.pointer.take(key.mouse)
      if (inHelp && answerInHelp(app, key, used)) {
        redraw()
      }
      return used
    },
    typing: () => isTyping(modeOf(shown.workspace.app.state, panels, features)),
    start: (connected) => {
      host = connected
      for (const { workspace } of places) {
        openIn(workspace.app, features)
      }
      const { app } = shown.workspace
      for (const panel of panels) {
        panel.start?.(app)
      }
      for (const feature of features) {
        feature.start?.(app)
      }
    },
    detach: () => {
      host = null
      shown.notifications.stop()
      stopSpinner?.()
      for (const feature of features) {
        feature.stop?.(shown.workspace.app)
      }
      for (const { workspace } of places) {
        closeIn(workspace.app, features)
      }
    },
    busy: () => places.some(({ workspace }) => workspace.busy()),
    idle: async () => {
      for (const { workspace } of places) {
        await workspace.idle()
      }
    },
  }
}
