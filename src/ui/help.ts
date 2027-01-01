// The list of keys, drawn over the panels. It is made from the registered actions and the keys
// bound to them, so it is right whatever a feature adds or the user remaps.
import { center, type Key, type Rect, truncate, widthOf } from "tui"
import { textsOf, usageOf } from "./command-line/registry.ts"
import { drawSearchLine } from "./components/search-line.ts"
import { type Area, drawOverlay, put, putMessage } from "./draw.ts"
import { focusOf, isSearchingHelp, modeOf, panelFocus } from "./focus.ts"
import { matchingGroups, putFound, wordsOf } from "./help-search.ts"
import {
  type Action,
  type ActiveBinding,
  type Context,
  contextsOf,
  type Focus,
  type Keymap,
  type Mode,
} from "./keymap/keymap.ts"
import { chordOf, displayKeys, formatKeys } from "./keymap/keys.ts"
import type { App } from "./panel.ts"
import { panels } from "./panels/index.ts"
import { overlayTheme } from "./theme.ts"

/** An action or a command in the help. */
export interface HelpEntry {
  /** The id of the action, or the name of the command. */
  readonly action: string
  /** Its keys as the user reads them, or nothing when it has none. */
  readonly keys: string
  readonly description: string
  /** What a search looks in, besides the keys of an action. */
  readonly searched: string
  /** The keys of an action, each in lower case: `pgdn`, and `pagedown` as the configuration says. */
  readonly names: readonly string[]
}

/** The actions of one context, or the commands. */
export interface HelpGroup {
  readonly title: string
  readonly entries: readonly HelpEntry[]
}

/** The group of the actions that change the layout, after the others that work everywhere. */
export const layoutGroup = "Layout"

/** What a context is called, for the user. */
export function titleOf(context: Context): string {
  if (context === "global") {
    return "Everywhere"
  }
  const name = context.slice(context.indexOf(":") + 1)
  const panel = context.startsWith("panel:") ? panels.find(({ id }) => id === name) : undefined
  return panel?.name ?? name.slice(0, 1).toUpperCase() + name.slice(1).replaceAll("-", " ")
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
 * those of the other places. An action bound in several contexts is in the first of them. Those that
 * work everywhere and have a group of their own come right after the others.
 */
export function helpGroups(keymap: Keymap, focus: Focus): HelpGroup[] {
  // The bindings of each place, by action, in one pass: the help is made again for each frame, and
  // searching all the bindings for each action of each place took longer than the frame.
  const places = new Map<Context, Map<string, ActiveBinding[]>>(
    contextsOf(focus).map((context) => [context, new Map<string, ActiveBinding[]>()]),
  )
  for (const binding of keymap.bindings()) {
    const { context, action } = binding
    const place = places.get(context) ?? new Map<string, ActiveBinding[]>()
    places.set(context, place)
    const own = place.get(action)
    if (own === undefined) {
      place.set(action, [binding])
    } else {
      own.push(binding)
    }
  }
  const left = new Map<string, Action>(keymap.actions().map((action) => [action.id, action]))
  const groups: HelpGroup[] = []
  for (const [context, place] of places) {
    const entries: HelpEntry[] = []
    const apart = new Map<string, HelpEntry[]>()
    const inPlace = [...place.values()].flat().flatMap((binding) => binding.modes)
    // The bindings are in the order of their actions, and so are the entries.
    for (const [id, own] of place) {
      const action = left.get(id)
      if (action !== undefined) {
        left.delete(id)
        const keys = orList(own.map((binding) => displayKeys(binding.chords)))
        const note = modeNote(
          own.flatMap((binding) => binding.modes),
          inPlace,
        )
        const description = action.description + note
        const group = context === "global" ? action.group : undefined
        const among = group === undefined ? entries : (apart.get(group) ?? [])
        if (group !== undefined) {
          apart.set(group, among)
        }
        among.push({
          action: id,
          keys,
          description,
          searched: `${id}\n${description}`,
          names: own.flatMap(({ chords }) => namesOf(chords)),
        })
      }
    }
    if (entries.length > 0) {
      groups.push({ title: titleOf(context), entries })
    }
    for (const [title, own] of apart) {
      groups.push({ title, entries: own })
    }
  }
  if (left.size > 0) {
    const entries = [...left.values()].map(
      ({ id, description }): HelpEntry => ({
        action: id,
        keys: "",
        description,
        searched: `${id}\n${description}`,
        names: [],
      }),
    )
    groups.push({ title: "Without keys", entries })
  }
  return groups
}

/** What the help shows: the actions, with the commands after those that work everywhere. */
function groupsOf({ state, keymap, commands }: App): HelpGroup[] {
  const groups = helpGroups(keymap, panelFocus(state, panels))
  const entries = commands.all().map((command): HelpEntry => {
    const { name } = command
    const { description } = textsOf(command)
    const keys = usageOf(command)
    return { action: name, keys, description, searched: `${keys}\n${description}`, names: [] }
  })
  if (entries.length === 0) {
    return groups
  }
  const everywhere = [titleOf("global"), layoutGroup]
  const after = groups.findLastIndex(({ title }) => everywhere.includes(title)) + 1
  groups.splice(after, 0, { title: "Commands", entries })
  return groups
}

/** The keys of a sequence, as the user reads them and as the configuration names them. */
function namesOf(chords: readonly string[]): string[] {
  return `${displayKeys(chords)} ${formatKeys(chords)}`.toLowerCase().split(" ")
}

/** Joins words as in a sentence: `h`, `h or Left`, `Shift+Tab, h or Left`. */
function orList(words: readonly string[]): string {
  const first = words.slice(0, -1).join(", ")
  return first === "" ? words.join("") : `${first} or ${words.slice(-1).join("")}`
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
  return center(work, Math.min(74, work.columns - 4), Math.min(lines + border, work.rows - 2))
}

/** What the help shows on a screen. */
interface HelpView {
  /** The size of the box and of its columns is that of the whole help, whatever is searched. */
  readonly box: Rect
  readonly keysWidth: number
  /** The words searched. */
  readonly words: readonly string[]
  /** The lines to scroll through. */
  readonly lines: readonly HelpLine[]
  /** How many actions and commands they hold. */
  readonly found: number
  /** The rows for them: a search has one below. */
  readonly rows: number
  readonly searchRows: number
}

function viewOf(app: App, screen: Rect): HelpView {
  const { help } = app.state
  const groups = groupsOf(app)
  const all = linesOf(groups)
  const box = boxOf(screen, all.length)
  const words = wordsOf(help?.query ?? "")
  const shown = words.length === 0 ? groups : matchingGroups(groups, words)
  const searchRows = isSearchingHelp(app.state) || words.length > 0 ? 1 : 0
  return {
    box,
    keysWidth: Math.max(...all.map((line) => widthOf(line.keys))),
    words,
    lines: words.length === 0 ? all : linesOf(shown),
    found: shown.reduce((sum, { entries }) => sum + entries.length, 0),
    rows: Math.max(0, box.rows - border - searchRows),
    searchRows,
  }
}

/** Keeps the first line in view between the start and the last page. */
function clampHelp(offset: number, lines: number, visible: number): number {
  return Math.max(0, Math.min(offset, lines - visible))
}

/** Says how many actions and commands a search finds. */
function countText(found: number): string {
  return found === 0 ? "no match" : found === 1 ? "1 match" : `${found} matches`
}

/** Draws the help over the panels. */
export function drawHelp(area: Area, app: App): void {
  const { frame, theme, rect } = area
  const view = viewOf(app, rect)
  const { box, words, lines, found, rows, searchRows } = view
  const outside: Area = { frame, theme, rect: box }
  const overlay = drawOverlay(outside, "Keys")
  const { x, y, columns } = overlay.rect
  const inside: Area = { frame, theme: overlayTheme(theme), rect: { x, y, columns, rows } }

  const first = clampHelp(app.state.help?.offset ?? 0, lines.length, rows)
  const shown = lines.slice(first, first + rows)
  const keysWidth = Math.min(view.keysWidth, columns >> 1)
  const room = columns - keysWidth - 4
  for (const [row, { title, keys, description }] of shown.entries()) {
    putFound(inside, 0, row, title, words, { bold: true })
    putFound(inside, 2, row, truncate(keys, keysWidth), words, { fg: theme.focus })
    putFound(inside, keysWidth + 4, row, truncate(description, room), words, {})
  }
  let end = box.columns - 2
  if (lines.length === 0) {
    putMessage(inside, "No key or command matches. Erase some of the text to see more.")
  }
  if (searchRows > 0) {
    const line: Rect = { x, y: y + rows, columns, rows: searchRows }
    const query = app.state.help?.query ?? ""
    drawSearchLine({ frame, theme: inside.theme, rect: line }, query, lines.length === 0)
    if (!isSearchingHelp(app.state)) {
      frame.cursor = null
    }
  }
  const notes: string[] = []
  if (shown.length < lines.length) {
    notes.push(`${first + 1}-${first + shown.length} of ${lines.length}`)
  }
  if (words.length > 0) {
    notes.push(countText(found))
  }
  if (notes.length > 0) {
    const position = ` ${notes.join(" · ")} `
    end -= widthOf(position)
    put(outside, end, box.rows - 1, position, { bg: theme.overlay, fg: theme.muted })
  }
  const answer = ignoredText(app)
  if (answer !== "") {
    put(outside, 2, box.rows - 1, truncate(answer, Math.max(0, end - 3)), {
      bg: theme.overlay,
      bold: true,
    })
  }
}

/** Says that the last key did nothing, and which one leaves the help, or first what is typed. */
function ignoredText({ state, keymap }: App): string {
  const ignored = state.help?.ignored ?? ""
  if (ignored === "") {
    return ""
  }
  const [id, does] = isSearchingHelp(state)
    ? ["search.cancel", "cancels"]
    : ["help.close", "closes"]
  // Only the keys that work now: Escape does not close the help while it shows what was found.
  const leave = keymap
    .reachable(modeOf(state, panels), focusOf(state, panels))
    .find(({ action }) => action === id)
  const how = leave === undefined ? "" : ` ${displayKeys(leave.chords)} ${does}.`
  return ` ${ignored} does nothing here.${how} `
}

/**
 * Keeps what a key or a click did while the help was open, so that the help answers one that does
 * nothing: without a word, the app looks frozen. Returns whether there is something else to say.
 *
 * @param used whether it did something.
 */
export function answerInHelp({ state }: App, key: Key, used: boolean): boolean {
  const { help } = state
  if (help === null) {
    return false
  }
  const chord = chordOf(key)
  const isClick = key.mouse?.action === "press"
  // The release of a key, or what the mouse sends after a click, says nothing new.
  if (!used && chord === null && !isClick) {
    return false
  }
  const before = help.ignored
  // Ctrl+z is for the terminal: it leaves the app for the shell.
  const isIgnored = !used && chord !== "ctrl+z"
  help.ignored = isIgnored ? (chord === null ? "A click" : displayKeys([chord])) : ""
  return help.ignored !== before
}

/** Opens the help at its start. */
export function openHelp({ state }: App): void {
  state.help = { offset: 0, ignored: "", query: "", left: 0 }
}

/** Scrolls the help. `distance` gives the lines to move by from the number of lines in view. */
export function scrollHelp(app: App, distance: (visible: number) => number): void {
  const { help } = app.state
  if (help === null) {
    return
  }
  const view = viewOf(app, app.screen())
  const { length } = view.lines
  const visible = Math.max(1, view.rows)
  const from = clampHelp(help.offset, length, visible)
  help.offset = clampHelp(from + distance(visible), length, visible)
}
