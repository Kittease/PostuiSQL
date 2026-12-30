/** Changes the keys of one action. */
export interface KeyOverride {
  /** The context the keys apply to, such as `grid`, or null for all those of the action. */
  readonly context: string | null
  /** The id of the action, such as `grid.delete-row`. */
  readonly action: string
  /** The sequences that replace the default ones. Empty to unbind the action. */
  readonly keys: readonly string[]
}

/** The colour given to one theme token. */
export interface ThemeOverride {
  readonly token: string
  readonly color: string
}

/** The content of `config.toml`, completed with the defaults. */
export interface Settings {
  readonly ui: {
    readonly mouse: boolean
    /** The name of a built-in theme. */
    readonly theme: string
    /** What the grid draws for NULL. */
    readonly nullText: string
  }
  readonly theme: readonly ThemeOverride[]
  readonly keys: readonly KeyOverride[]
  readonly editor: {
    /** The external editor, or null to follow `$VISUAL` and `$EDITOR`. */
    readonly command: string | null
  }
  readonly grid: {
    /** How many rows are read at a time. */
    readonly windowSize: number
  }
}

/** The settings used when no file changes them. */
export const defaultSettings: Settings = {
  ui: { mouse: true, theme: "dark", nullText: "NULL" },
  theme: [],
  keys: [],
  editor: { command: null },
  grid: { windowSize: 200 },
}
