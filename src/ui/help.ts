// The list of keys, drawn over the panels. It is made from the registered actions and the keys
// bound to them, so it is right whatever a feature adds or the user remaps.
import { center, drawBox, paint, type Rect, truncate, widthOf } from "tui"
import { type Area, put } from "./draw.ts"
import { panelFocus } from "./focus.ts"
import {
  type Action,
  type Context,
  contextsOf,
  type Focus,
  type Keymap,
  type Mode,
} from "./keymap/keymap.ts"
import { displayKeys } from "./keymap/keys.ts"
import type { App } from "./panel.ts"
import { panels } from "./panels/index.ts"

/** An action in the help. */
export interface HelpEntry {
  readonly action: string
  /** Its keys as the user reads them, or nothing when it has none. */
  readonly keys: string
  readonly description: string
}

/** The actions of one context. */
export interface HelpGroup {
  readonly title: string
  readonly entries: readonly HelpEntry[]
}

/** What a context is called, for the user. */
export function titleOf(context: Context): string {
  if (context === "global") {
    return "Everywhere"
  }
  const name = context.slice(context.indexOf(":") + 1)
  const panel = context.startsWith("panel:") ? panels.find(({ id }) => id === name) : undefined
  return panel?.name ?? name.slice(0, 1).toUpperCase() + name.slice(1)
}

/**
 * Says in which modes keys work, when normal mode is not one of them. A place without keys in
 * normal mode, such as a search being typed, has only one mode and needs no note.
 *
 * @param inPlace the modes of all the keys of the same context.
 */
export function modeNote(modes: readonly Mode[], inPlace: readonly Mode[]): string {
  return modes.includes("normal") || !inPlace.includes("normal")
    ? ""
    : ` (${[...new Set(modes)].join(" or ")} mode)`
}

/**
 * Every action once, grouped by context: those of the focus first, from the innermost out, then
 * those of the other places. An action bound in several contexts is in the first of them.
 */
export function helpGroups(keymap: Keymap, focus: Focus): HelpGroup[] {
  const bindings = keymap.bindings()
  const contexts = new Set<Context>([
    ...contextsOf(focus),
    ...bindings.map((binding) => binding.context),
  ])
  const left = new Map<string, Action>(keymap.actions().map((action) => [action.id, action]))
  const groups: HelpGroup[] = []
  for (const context of contexts) {
    const entries: HelpEntry[] = []
    const inPlace = bindings
      .filter((binding) => binding.context === context)
      .flatMap((binding) => binding.modes)
    for (const { id, description } of keymap.actions()) {
      const own = bindings.filter((binding) => binding.action === id && binding.context === context)
      if (own.length > 0 && left.delete(id)) {
        const keys = own.map((binding) => displayKeys(binding.chords)).join(" or ")
        const note = modeNote(
          own.flatMap((binding) => binding.modes),
          inPlace,
        )
        entries.push({ action: id, keys, description: description + note })
      }
    }
    if (entries.length > 0) {
      groups.push({ title: titleOf(context), entries })
    }
  }
  if (left.size > 0) {
    const entries = [...left.values()].map(
      ({ id, description }): HelpEntry => ({ action: id, keys: "", description }),
    )
    groups.push({ title: "Without keys", entries })
  }
  return groups
}

/** A line of the help: the title of a group, an action, or an empty line between two groups. */
interface HelpLine {
  readonly title: string
  readonly keys: string
  readonly description: string
}

function linesOf(groups: readonly HelpGroup[]): HelpLine[] {
  const lines: HelpLine[] = []
  for (const { title, entries } of groups) {
    if (lines.length > 0) {
      lines.push({ title: "", keys: "", description: "" })
    }
    lines.push({ title, keys: "", description: "" })
    for (const { keys, description } of entries) {
      lines.push({ title: "", keys, description })
    }
  }
  return lines
}

/** The rows of the box that hold no line: its border. */
const border = 2

/** The box, in the middle of the panels: the two lines at the bottom stay visible. */
function boxOf(screen: Rect, lines: number): Rect {
  const work: Rect = { ...screen, rows: Math.max(0, screen.rows - 2) }
  return center(work, Math.min(72, work.columns - 4), Math.min(lines + border, work.rows - 2))
}

/** Keeps the first line in view between the start and the last page. */
function clampHelp(offset: number, lines: number, visible: number): number {
  return Math.max(0, Math.min(offset, lines - visible))
}

/** Draws the help over the panels. */
export function drawHelp(area: Area, app: App): void {
  const { frame, theme, rect } = area
  const lines = linesOf(helpGroups(app.keymap, panelFocus(app.state, panels)))
  const box = boxOf(rect, lines.length)
  const surface = { bg: theme.overlay, fg: theme.focus }
  frame.cursor = null
  paint(frame, box, surface)
  const inner = drawBox(frame.cells, box, {
    border: "rounded",
    style: frame.styles.style(surface),
  })
  const outside: Area = { frame, theme, rect: box }
  put(outside, 2, 0, " Keys ", { bg: theme.overlay, bold: true })

  const first = clampHelp(app.state.help?.offset ?? 0, lines.length, inner.rows)
  const shown = lines.slice(first, first + inner.rows)
  const inside: Area = {
    frame,
    theme,
    rect: { x: inner.x + 1, y: inner.y, columns: inner.columns - 2, rows: inner.rows },
  }
  // Measured on every line, so that the descriptions stay in place while scrolling.
  const widest = Math.max(...lines.map((line) => widthOf(line.keys)))
  const keysWidth = Math.min(widest, inside.rect.columns >> 1)
  const room = inside.rect.columns - keysWidth - 4
  for (const [row, { title, keys, description }] of shown.entries()) {
    put(inside, 0, row, title, { bg: theme.overlay, bold: true })
    put(inside, 2, row, truncate(keys, keysWidth), { bg: theme.overlay, fg: theme.focus })
    put(inside, keysWidth + 4, row, truncate(description, room), { bg: theme.overlay })
  }
  if (shown.length < lines.length) {
    const position = ` ${first + 1}-${first + shown.length} of ${lines.length} `
    const column = box.columns - 2 - widthOf(position)
    put(outside, column, box.rows - 1, position, { bg: theme.overlay, fg: theme.muted })
  }
}

/** Opens the help at its start. */
function openHelp({ state }: App): void {
  state.help = { offset: 0 }
}

/** Scrolls the help. `distance` gives the lines to move by from the number of lines in view. */
function scrollHelp(app: App, distance: (visible: number) => number): void {
  const { help } = app.state
  if (help === null) {
    return
  }
  const { length } = linesOf(helpGroups(app.keymap, panelFocus(app.state, panels)))
  const visible = Math.max(1, boxOf(app.screen(), length).rows - border)
  const from = clampHelp(help.offset, length, visible)
  help.offset = clampHelp(from + distance(visible), length, visible)
}

/** The actions that open the help, and those that work while it is open. */
export function helpActions(app: App): readonly Action[] {
  const context = "component:help"
  const halfPage = (visible: number) => Math.max(1, visible >> 1)
  return [
    {
      id: "app.help",
      description: "show the keys",
      hint: { label: "help", pinned: true },
      bindings: [{ context: "global", keys: "?" }],
      run: () => openHelp(app),
    },
    {
      id: "help.down",
      description: "scroll down",
      hint: { label: "scroll" },
      bindings: [
        { context, keys: "j" },
        { context, keys: "down" },
      ],
      run: ({ count }) => scrollHelp(app, () => count),
    },
    {
      id: "help.up",
      description: "scroll up",
      hint: { label: "scroll" },
      bindings: [
        { context, keys: "k" },
        { context, keys: "up" },
      ],
      run: ({ count }) => scrollHelp(app, () => -count),
    },
    {
      id: "help.half-page-down",
      description: "scroll half a page down",
      bindings: [
        { context, keys: "ctrl+d" },
        { context, keys: "pagedown" },
      ],
      run: ({ count }) => scrollHelp(app, (visible) => count * halfPage(visible)),
    },
    {
      id: "help.half-page-up",
      description: "scroll half a page up",
      bindings: [
        { context, keys: "ctrl+u" },
        { context, keys: "pageup" },
      ],
      run: ({ count }) => scrollHelp(app, (visible) => -count * halfPage(visible)),
    },
    {
      id: "help.top",
      description: "go to the start",
      bindings: [{ context, keys: "gg" }],
      run: () => scrollHelp(app, () => Number.NEGATIVE_INFINITY),
    },
    {
      id: "help.bottom",
      description: "go to the end",
      bindings: [{ context, keys: "G" }],
      run: () => scrollHelp(app, () => Number.POSITIVE_INFINITY),
    },
    {
      id: "help.close",
      description: "close the help",
      hint: { label: "close", pinned: true },
      bindings: [
        { context, keys: "escape" },
        { context, keys: "?" },
        { context, keys: "q" },
      ],
      run: () => {
        app.state.help = null
      },
    },
  ]
}
