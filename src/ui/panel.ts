import type { Services } from "../core/index.ts"
import type { Area } from "./draw.ts"
import type { AppState, OpenObject, PanelId, TabId } from "./state.ts"

/** The running app, as panels and effects see it. */
export interface App {
  readonly state: AppState
  readonly services: Services
  /** Draws again. Call it after a change that no key caused, such as one made by a timer. */
  redraw: () => void
  /**
   * Starts work that waits for a service, and redraws when it ends. An error becomes a
   * notification, unless the work was cancelled.
   */
  run: (effect: () => Promise<void>) => void
  /** Closes the interface. */
  quit: () => void
}

/** What a panel or a tab receives to draw its content. The shell has drawn what is around. */
export interface PanelArea extends Area {
  readonly state: AppState
  /** Whether the panel has the focus. */
  readonly focused: boolean
}

/** Tabs written in the top border of a panel. */
export interface TabStrip {
  readonly titles: readonly string[]
  /** The index of the tab shown. */
  readonly active: number
}

/**
 * One of the six numbered panels. Each has its own file in `panels/` and its line in
 * `panels/index.ts`. A panel never imports another one: they share the state.
 */
export interface Panel {
  readonly id: PanelId
  /** Written in the top border, after the number. */
  title: (state: AppState) => string
  /** Written in place of the title. */
  tabs?: (state: AppState) => TabStrip
  /** Written in the bottom border. */
  footer?: (state: AppState) => string
  /** How many rows the content would fill, for the panels whose height follows it. */
  contentRows?: (state: AppState) => number
  /** Called once when the interface opens, to load what the panel shows. */
  start?: (app: App) => void
  draw: (area: PanelArea) => void
}

/** A tab of the results panel. Each has its own file in `tabs/` and its line in `tabs/index.ts`. */
export interface ResultsTab {
  readonly id: TabId
  readonly title: string
  /** Whether the tab exists for what is open. Without it, it always does. */
  appliesTo?: (open: OpenObject | null) => boolean
  draw: (area: PanelArea) => void
}
