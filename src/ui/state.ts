import {
  type ActiveProfile,
  defaultSettings,
  type RelationRef,
  type Scope,
  type Settings,
} from "../core/index.ts"
import { mainPanels, sidebarPanels, type tabIds } from "../generated/ids.ts"
import {
  createFeatureStates,
  createSharedStates,
  type FeatureStates,
  type SharedStates,
} from "../generated/states.ts"
import type { Dialog } from "./components/dialog.ts"
import { createEditor, type EditorState } from "./editor/editor.ts"
import { Highlighter } from "./editor/highlight.ts"
import type { VimOptions } from "./editor/vim.ts"
import { engineOfSession } from "./engine.ts"
import type { Grid } from "./grid/grid.ts"
import type { Mode } from "./keymap/keymap.ts"
import { panelIds } from "./panel-ids.ts"
import type { Theme } from "./theme.ts"
import { themeOf } from "./theme-settings.ts"

export { mainPanels, sidebarPanels }

export type SidebarPanelId = (typeof sidebarPanels)[number]
export type MainPanelId = (typeof mainPanels)[number]
export type PanelId = SidebarPanelId | MainPanelId

/** The panel with the focus when the app starts, and the one on its right. */
const firstPanels: readonly PanelId[] = ["profiles", "results"]

/** The tabs of the results panel. */
export type TabId = (typeof tabIds)[number]

/** What panels 5 and 6 are about. */
export type OpenObject =
  | { readonly kind: "table"; readonly relation: RelationRef }
  | { readonly kind: "query"; readonly title: string }
  /** A saved query, by its scope and its name. */
  | { readonly kind: "snippet"; readonly scope: Scope; readonly name: string }

/** A message on the right of the status line. */
export interface Notification {
  /** Tells two messages with the same text apart. */
  readonly id: number
  /** A plain sentence that says what happened and what to do. */
  readonly message: string
  readonly level: "info" | "success" | "warning" | "error"
  /** Whether it comes from another connection, whose name its text starts with. */
  readonly isNamed: boolean
}

/** Work that is running, as the hint line shows it. */
export interface BusyTask {
  readonly id: number
  /** What it does, as in `Connecting to shop`. */
  readonly label: string
  /** When it started, by the clock of the services. */
  readonly since: number
  /** Asks it to stop, or null when it cannot. */
  readonly cancel: (() => void) | null
  /** Whether it was asked to stop. */
  readonly cancelling: boolean
}

/** The list of keys, while it is open over the panels. */
export interface HelpState {
  /** The first line in view. A resize can leave it past the end: drawing and scrolling allow it. */
  offset: number
  /** The last key, or the click, when it did nothing: the help says so. Otherwise empty. */
  ignored: string
  /** What it is searched for, or an empty text. */
  query: string
  /** The first line in view before the search: clearing it goes back there. */
  left: number
}

/** A search whose text is being typed after `/`, whatever it looks in. */
export interface TypedSearch {
  /** The text typed so far. */
  readonly pattern: () => string
  /** Replaces the text and shows its first match. */
  readonly type: (pattern: string) => void
  /** Ends the typing and stays on the match. Returns a message when there is none, or null. */
  readonly accept: () => string | null
  /** Goes back to where the search started and forgets it. */
  readonly cancel: () => void
  /** A component whose own keys work too, and win over those of a search. */
  readonly component?: string
}

/**
 * Everything the screen shows. `view` only reads it, except for the part of a list that is in view,
 * which `drawList` keeps; the functions of `actions.ts` and the effects of the panels change it.
 *
 * These are the fields of the shell. A feature has its own in a file named `<name>.state.ts`, which
 * exports the type `<Name>State` and the function `create<Name>State`: they are in `state.<name>`.
 * When the file also has `export const shared = true`, every connection has the same object.
 */
export interface AppState extends FeatureStates {
  /**
   * The settings in force: those of `config.toml`, then what `:theme` and `:set` changed for the
   * session. Only `changeSettings` replaces them, so that the theme follows. The keys of actions are
   * applied once, when the app is created.
   */
  settings: Settings
  /** The colours of `settings`. */
  theme: Theme
  /** The mode, unless the component with the focus has its own: `modeOf` tells which one counts. */
  mode: Mode
  focus: PanelId
  /** The sidebar panel that had the focus last: it is the one expanded on a short terminal. */
  lastSidebar: SidebarPanelId
  /**
   * Every panel, from the one that had the focus last to the one that had it the longest ago: moving
   * into a part of the layout goes back to the one that comes first here.
   */
  recentPanels: readonly PanelId[]
  /** Whether the focused panel fills the work area. */
  zoomed: boolean
  /** The tab the user chose. `activeTab` tells which one is shown. */
  tab: TabId
  /** The profile the app is connected to, which has no scope when it comes from a URL. */
  profile: ActiveProfile | null
  /**
   * This field and `editor`, `tab`, `grid`, `sources`, `run.results` and `run.failure` are those of
   * the active buffer. The other buffers are in `buffers`.
   */
  open: OpenObject | null
  /** The text of the SQL panel. */
  editor: EditorState
  /** The rows of the Results tab, or null when nothing was run. */
  grid: Grid | null
  /** The messages not dismissed yet, errors first. The status line shows the first one. */
  notifications: readonly Notification[]
  /** How many messages there have been, to number the next one. */
  notified: number
  /** What is running, in the order it started. */
  busy: readonly BusyTask[]
  /** How many tasks there have been, to number the next one. */
  started: number
  help: HelpState | null
  /** The search being typed. It takes every key. */
  searching: TypedSearch | null
  /** The questions waiting for the user, in order. The first one is on the screen. */
  dialogs: readonly Dialog[]
}

/**
 * The state of the app when it starts.
 *
 * @param editorOptions what the SQL editors use besides their text.
 * @param shared the states that it has in common with those of the other connections.
 */
export function createState(
  settings: Settings = defaultSettings,
  editorOptions: VimOptions = {},
  shared: SharedStates = createSharedStates(),
): AppState {
  const features = createFeatureStates(shared)
  const highlighter = new Highlighter(() => engineOfSession(features.session))
  return {
    settings,
    theme: themeOf(settings).theme,
    mode: "normal",
    focus: "profiles",
    lastSidebar: "profiles",
    recentPanels: [...firstPanels, ...panelIds.filter((id) => !firstPanels.includes(id))],
    zoomed: false,
    tab: "results",
    profile: null,
    open: null,
    editor: createEditor("", editorOptions, highlighter),
    grid: null,
    notifications: [],
    notified: 0,
    busy: [],
    started: 0,
    help: null,
    searching: null,
    dialogs: [],
    ...features,
  }
}
