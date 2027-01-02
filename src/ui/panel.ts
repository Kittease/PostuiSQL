import type { Key, KeyName, Rect } from "tui"
import type { Services } from "../core/index.ts"
import type { Command, Commands } from "./command-line/registry.ts"
import type { Dialog } from "./components/dialog.ts"
import type { ListItem, ListState } from "./components/list.ts"
import type { Area } from "./draw.ts"
import type { Action, Focus, Keymap, Mode } from "./keymap/keymap.ts"
import type { AppState, OpenObject, PanelId, TabId } from "./state.ts"

/** The connections that are open at the same time, each in a workspace of its own. */
export interface Workspaces {
  /**
   * Opens a workspace that is not connected, and shows it. Gives its app, to connect it. The one that
   * was on the screen stays behind, as it is.
   */
  readonly open: () => App
  /** Shows a workspace as it was left. Does nothing when it is closed. */
  readonly show: (id: number) => void
  /**
   * Closes a workspace, with its connection and all that it runs: whoever calls it has asked what
   * would be lost. The one that was on the screen before is shown again. The last one stays.
   */
  readonly close: (id: number) => void
}

/**
 * The running app, as panels and effects see it: that of one connection. Work that waits keeps it, and
 * so stays on that connection, whichever is on the screen by then.
 */
export interface App {
  /** The number of its workspace, never used again. */
  readonly id: number
  readonly state: AppState
  readonly services: Services
  /** The registered actions and the keys bound to them. */
  readonly keymap: Keymap
  /** What can be typed after `:`. */
  readonly commands: Commands
  /**
   * The size of the screen when it was last drawn, for the actions that move by a page. As for
   * `Feature.draw`, it does not have the rows of a long message.
   */
  screen: () => Rect
  /** Draws again. Call it after a change that no key caused, such as one made by a timer. */
  redraw: () => void
  /**
   * Starts work that waits for a service, and redraws when it ends. An error becomes a
   * notification, unless the work was cancelled.
   */
  run: (effect: () => Promise<void>) => void
  /**
   * Shows a dialog, or makes it wait for the end of those before it. Features call `confirm`,
   * `prompt`, `select` and `form` of `components/dialog.ts` instead.
   */
  openDialog: (dialog: Dialog) => void
  /**
   * Leaves the terminal to another program while `work` runs, then draws the interface again. No
   * key reaches the interface meanwhile.
   */
  lendTerminal: (work: () => Promise<void>) => Promise<void>
  /** Closes the interface, unless a guard refuses. */
  quit: () => void
  /** Closes the interface without asking the guards. */
  close: () => void
  /**
   * Adds a check that `quit` makes first. A guard that returns false keeps the interface open, and
   * says why or asks the user what to do. The guards after it are not asked until the next `quit`.
   */
  guardQuit: (mayQuit: () => boolean) => void
  readonly workspaces: Workspaces
  /** Whether its connection is on the screen, for a timer that must wait while it is behind. */
  isShown: () => boolean
  /**
   * Calls `visit` with the app of every connection, that on the screen first. Only for what is about all
   * of them, such as a file that changed: test/boundary.test.ts lists the folders that may call it.
   */
  everyWorkspace: (visit: (app: App) => void) => void
}

/**
 * The actions of one feature, as `<name>Actions` in a file named `<name>.actions.ts`. It is called
 * once, when the app is created: the actions keep the app to work on it.
 */
export type ActionSet = (app: App) => readonly Action[]

/**
 * The commands of one feature, typed after `:`, as `<name>Commands` in a file named
 * `<name>.commands.ts`. It is called once, as an `ActionSet`.
 */
export type CommandSet = (app: App) => readonly Command[]

/**
 * What a feature adds to the shell besides its panels, tabs and actions, as `<name>Feature` in a file
 * named `<name>.feature.ts`.
 */
export interface Feature {
  /**
   * Called once when the interface opens, after the panels: to load what every connection shares. What
   * is about one connection belongs in `open`.
   */
  start?: (app: App) => void
  /**
   * Called once when the interface has closed, with the connection that was on the screen, before
   * `close`: to stop a timer, for instance.
   */
  stop?: (app: App) => void
  /**
   * Called for each workspace when it opens, after the panels and before `start`: to follow its
   * connection, or guard `quit`.
   */
  open?: (app: App) => void
  /** Called for a workspace each time it replaces another one on the screen: to do what waited for it. */
  show?: (app: App) => void
  /** Called for each workspace when it closes, with the interface or before: to end its work. */
  close?: (app: App) => void
  /**
   * Called before each frame, with the whole screen: to take away what is no longer true, so that no
   * frame shows it. Only what must be right in that same frame belongs here.
   */
  prepare?: (screen: Rect, app: App) => void
  /**
   * Draws over the panels, each time the screen is drawn. The last two rows of `screen` are the status
   * and hint lines, which should stay visible. A long message has rows of its own, which `screen` does
   * not have.
   */
  draw?: (screen: Area, app: App) => void
  /**
   * Takes a click before the panels, while it shows something over them that leaves them the keys.
   * Returns whether it did. What takes all the keys needs none: the panels get no click then.
   */
  click?: (app: App) => boolean
  /**
   * What the mouse does while the feature takes all the keys. Without it, a click then does nothing
   * and the wheel acts as arrow keys.
   */
  mouse?: FeatureMouse
  /** What takes the keys in place of the focused panel, or null when the feature does not. */
  focus?: (state: AppState) => Focus | null
  /** The list that the keys of lists work on, when they are among those of `focus`. */
  list?: (state: AppState) => ListState | null
  /** Opens an item of that list, as for a panel. */
  openItem?: (app: App, item: ListItem) => void
  /**
   * The mode its keys are read in, while it takes them. Without it, normal mode when it takes all of
   * them, and otherwise that of the app.
   */
  mode?: (state: AppState) => Mode | null
  /**
   * Takes what is typed while the feature has the keys: those that no binding wants, in a mode where
   * keys are text. Returns whether the key was of use.
   */
  type?: (app: App, key: Key) => boolean
  /**
   * Set when it has a component that reads its keys itself, as a panel can. That component gets each
   * key before the keymap, while the feature has the keys.
   */
  input?: PanelInput
}

/** What the mouse does on what a feature draws over the panels. */
export interface FeatureMouse {
  /**
   * Takes a click on a cell of the screen. Returns the key that a double click stands for, or null
   * when a second click is only another click.
   */
  readonly click: (app: App, x: number, y: number) => KeyName | null
  /** Takes a turn of the wheel, as a number of rows, up when it is negative. */
  readonly scroll: (app: App, distance: number) => void
}

/** What a panel or a tab receives to draw its content. The shell has drawn what is around. */
export interface PanelArea extends Area {
  readonly state: AppState
  /** Whether the panel has the focus. */
  readonly focused: boolean
}

/** A place in the content of a panel, counted from its top left, and the size of that content. */
export interface PointedCell {
  readonly column: number
  readonly row: number
  readonly columns: number
  readonly rows: number
}

/** What the mouse does on the content of a panel or of a tab. A list that fills its place needs none. */
export interface PanelMouse {
  /**
   * Takes a click, once the panel has the focus. Returns the key that a double click stands for, or
   * null when a second click is only another click.
   */
  readonly click: (app: App, at: PointedCell) => KeyName | null
  /**
   * Takes a double click, given where the first click was, when no key of a name stands for it: when
   * `click` gave null.
   */
  readonly doubleClick?: (app: App, at: PointedCell) => void
  /**
   * Scrolls the content by a number of rows, up when it is negative, whichever panel has the focus.
   * `rows` is the height of the content.
   */
  readonly scroll: (app: App, distance: number, rows: number) => void
}

/** Tabs written in the top border of a panel. */
export interface TabStrip {
  /** Written before the tabs, when their titles do not say what the panel is. */
  readonly label?: string
  readonly titles: readonly string[]
  /** The index of the tab shown. */
  readonly active: number
}

/**
 * The keys of a component that edits text with modes and sequences of its own, such as the SQL
 * editor. It takes each key before the keymap. Its commands are still registered as actions, so
 * that the help lists them and the settings can change their keys.
 */
export interface PanelInput {
  /** Takes a key. Returns the keys it has no use for, which the keymap then takes in order. */
  handle: (app: App, key: Key) => readonly Key[]
  /** The keys typed so far of a sequence that is not complete, or an empty string. */
  pending: (state: AppState) => string
  /** What is typed on the last line of the screen, such as `/orders`, or null. */
  prompt: (state: AppState) => string | null
}

/**
 * One of the numbered panels, as `<name>Panel` in the file `panels/<name>.panel.ts`, where `<name>`
 * is its id. The file also exports its `place`. A panel never imports another one: they share the
 * state.
 */
export interface Panel {
  readonly id: PanelId
  /** What the panel is called, in its border and in the help. */
  readonly name: string
  /** Written in the top border in place of the name. */
  title?: (state: AppState) => string
  /** Written in place of the title, unless null. */
  tabs?: (state: AppState) => TabStrip | null
  /** Shows one of these tabs, by its index, when it is clicked. */
  openTab?: (state: AppState, index: number) => void
  /** Written in the bottom border, which has room for that many columns. */
  footer?: (state: AppState, columns: number) => string
  /**
   * Where the border names the connection once several are open, for a panel that is about it: before
   * the footer, or in the title or the label of the tabs, before what follows the first ` · `.
   */
  readonly names?: "title" | "footer"
  /**
   * The component of the panel that has the focus with it, or null: its bindings, in the context
   * `component:<name>`, win over those of the panel.
   */
  component?: (state: AppState) => string | null
  /**
   * The list that has the focus with the panel, or null: the keys of lists work on it. They win over
   * the bindings of `component` when both are given.
   */
  list?: (state: AppState) => ListState | null
  /**
   * The mode of that component, or null when it has none of its own: `AppState.mode` is then the
   * one that counts. For a component that knows its mode itself, such as the grid.
   */
  mode?: (state: AppState) => Mode | null
  /** Opens an item of the list, when its keys are pressed. */
  openItem?: (app: App, item: ListItem) => void
  /** What the mouse does on the content, unless it is a list, or null when it does nothing. */
  mouse?: (state: AppState) => PanelMouse | null
  /** Set when the panel has a component that reads its keys itself. */
  input?: PanelInput
  /** How many rows the content would fill, for the panels whose height follows it. */
  contentRows?: (state: AppState) => number
  /** Called once when the interface opens, to load what the panel shows for every connection. */
  start?: (app: App) => void
  /** Called for each workspace when it opens, before `start`: to follow its connection. */
  open?: (app: App) => void
  /** Called for each workspace when it closes, with the interface or before. */
  close?: (app: App) => void
  draw: (area: PanelArea) => void
}

/** A tab of the results panel, as `<name>Tab` in the file `tabs/<name>.tab.ts`: `<name>` is its id. */
export interface ResultsTab {
  readonly id: TabId
  readonly title: string
  /** Whether the tab exists for what is open. Without it, it always does. */
  appliesTo?: (open: OpenObject | null, state: AppState) => boolean
  /** Written in the bottom border of the panel while the tab is shown. */
  footer?: (state: AppState) => string
  /** The component of the tab that has the focus with it, or null, as for a panel. */
  component?: (state: AppState) => string | null
  /** The mode of that component, or null, as for a panel. */
  mode?: (state: AppState) => Mode | null
  /** The list of the tab, whose keys then work on it, or null, as for a panel. */
  list?: (state: AppState) => ListState | null
  /** Opens an item of that list, as for a panel. */
  openItem?: (app: App, item: ListItem) => void
  /** What the mouse does on the content, or null, as for a panel. */
  mouse?: (state: AppState) => PanelMouse | null
  draw: (area: PanelArea) => void
}
