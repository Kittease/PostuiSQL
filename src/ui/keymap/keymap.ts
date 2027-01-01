// The keymap: a registry of actions and the engine that turns key presses into them.
//
// The engine knows nothing of the screen. The app passes it each key with the current mode and
// what has the focus, and acts on the result.
import type { Key } from "tui"
import { chordOf, formatKeys, isPrintable, parseKeys } from "./keys.ts"

/** What typing means now. In insert and command modes, printable keys are text. */
export type Mode = "normal" | "insert" | "visual" | "command"

/** Where a binding applies: everywhere, in one panel, or in one component of a panel. */
export type Context = "global" | `panel:${string}` | `component:${string}`

/** The names of the panel and the component that have the focus. */
export interface Focus {
  panel?: string
  component?: string
  /** Whether the component is over everything else: only its own bindings apply. */
  modal?: boolean
  /** What the component is in, such as the dialog or the tab around a list: its bindings apply too. */
  around?: string
  /** What that is in, in its turn, such as the form of a feature around a list in the form. */
  outside?: string
}

/** A key sequence that runs an action in one context. */
export interface Binding {
  context: Context
  /** One sequence as `parseKeys` reads it: `j`, `gg`, `ctrl+w h`. */
  keys: string
  /** The modes it applies in: normal mode only unless set. */
  modes?: readonly Mode[]
}

/** What an action is told when its keys are pressed. */
export interface Invocation {
  /** The count typed before or among the keys, or 1. Two counts multiply: `2 ctrl+w 5 >` is 10. */
  count: number
  /** Whether a count was typed: `G` goes to the last row, `1G` to the first. */
  counted: boolean
  mode: Mode
  /** The context of the binding that ran. */
  context: Context
}

/** How the hint line shows an action. */
export interface Hint {
  /** What the action does, in a word or two. Actions with the same label share one hint. */
  label: string
  /** The label to use instead when there is no room for every hint. It is shared in the same way. */
  short?: string
  /** The only panel whose hints show it. Unset, it is shown wherever its keys work. */
  panel?: string
  /** Whether it stays when there is no room for every hint. It is then the last one. */
  pinned?: boolean
  /** Whether it is of use now. Unset, it always is. */
  when?: () => boolean
}

/** Something the user can do with keys. */
export interface Action {
  /** A stable name that configuration refers to, such as `grid.delete-row`. */
  id: string
  /** What it does, in a few words, for the help and the hints. */
  description: string
  /** The title that the help gives it, apart from the other actions that work everywhere. */
  group?: string
  /** For the most useful actions of a context. The others are only in the help. */
  hint?: Hint
  /** The default bindings. `Keymap.bindings` gives the ones in force. */
  bindings: readonly Binding[]
  /**
   * Set when it edits data. The app then refuses it on a read-only profile, with a message, and
   * hides its hint: `run` is not called.
   */
  edits?: boolean
  /**
   * Whether it has no use for its keys now. They then run what the contexts around bind them to, and
   * this action only when that is nothing. Unset, it always keeps them.
   */
  yields?: () => boolean
  run: (invocation: Invocation) => void
}

/** A binding in force. */
export interface ActiveBinding {
  /** The id of the action it runs. */
  action: string
  context: Context
  modes: readonly Mode[]
  /** The sequence, one chord per key press. `formatKeys` writes it for the user. */
  chords: readonly string[]
}

/**
 * What became of a key.
 * - `handled`: it completed the keys of `action`, which has run.
 * - `pending`: it is part of a count or a sequence; `Keymap.pending` says what was typed.
 * - `cancelled`: it was Escape, and dropped the pending keys.
 * - `passthrough`: the keymap does not want it. The focused component may: text in insert and
 *   command modes, a paste, the mouse.
 * - `unhandled`: nothing is bound to `keys`, which were dropped.
 */
export type KeyResult =
  | { type: "handled"; action: string }
  | { type: "pending" }
  | { type: "cancelled" }
  | { type: "passthrough" }
  | { type: "unhandled"; keys: string }

/** The actions of the app, the keys bound to them, and the keys typed so far. */
export interface Keymap {
  /**
   * Adds an action with its default bindings. Throws, and adds nothing, when the id is taken or
   * when a binding is invalid or conflicts with another.
   */
  register: (action: Action) => void
  /** Binds more keys to an action. Throws when the binding is invalid or conflicts with another. */
  bind: (action: string, binding: Binding) => void
  /** Removes the bindings of an action, in one context or in all of them. */
  unbind: (action: string, context?: Context) => void
  /** Every action, in registration order. */
  actions: () => readonly Action[]
  /** Every binding in force, in the order of their actions, whenever they were bound. */
  bindings: () => readonly ActiveBinding[]
  /** The bindings whose keys work in a mode and a place, from the innermost context out. */
  reachable: (mode: Mode, focus: Focus) => readonly ActiveBinding[]
  /**
   * Takes a key. The focused component's bindings win over its panel's, which win over the
   * global ones. Pending keys are dropped when the mode or the focus is no longer the same.
   */
  handle: (key: Key, mode: Mode, focus: Focus) => KeyResult
  /** The counts and keys typed so far, in that order: `5g`, `ctrl+w 10`, or an empty string. */
  pending: () => string
  /** Drops the pending keys. Call it when the mode or the focus changes without a key. */
  reset: () => void
}

/** Enough for any table, and far from where numbers lose precision. */
const maxCount = 999_999_999

/** Whether printable keys are text in a mode, rather than commands and counts. */
export function isTyping(mode: Mode): boolean {
  return mode === "insert" || mode === "command"
}

/** The contexts a key is looked up in, innermost first. */
export function contextsOf(focus: Focus): Context[] {
  const contexts: Context[] = []
  if (focus.component !== undefined) {
    contexts.push(`component:${focus.component}`)
    if (focus.around !== undefined) {
      contexts.push(`component:${focus.around}`)
    }
    if (focus.outside !== undefined) {
      contexts.push(`component:${focus.outside}`)
    }
    if (focus.modal === true) {
      return contexts
    }
  }
  if (focus.panel !== undefined) {
    contexts.push(`panel:${focus.panel}`)
  }
  contexts.push("global")
  return contexts
}

function startsWith(chords: readonly string[], start: readonly string[]): boolean {
  return start.length <= chords.length && start.every((chord, index) => chord === chords[index])
}

/** Reads a binding, and refuses one whose keys could never run it. */
function activate(action: string, binding: Binding): ActiveBinding {
  const modes = binding.modes ?? ["normal"]
  const chords = parseKeys(binding.keys)
  const first = chords[0] ?? ""
  const refuse = (reason: string) =>
    new Error(`Cannot bind "${formatKeys(chords)}" to ${action}: ${reason}`)
  if (chords.length > 1 && chords.includes("escape")) {
    throw refuse("Escape cancels a sequence. Bind it alone or choose other keys.")
  }
  if (/^[1-9]$/.test(first) && modes.some((mode) => !isTyping(mode))) {
    throw refuse("a digit starts a count. Start with another key.")
  }
  if (isPrintable(first) && modes.some(isTyping)) {
    throw refuse(
      "printable keys are text in insert and command modes. Start with a key that types nothing.",
    )
  }
  return { action, context: binding.context, modes, chords }
}

/** Refuses a binding when it or another one in its context and modes would hide the other. */
function refuseConflict(binding: ActiveBinding, others: readonly ActiveBinding[]): void {
  for (const other of others) {
    if (
      other.context !== binding.context ||
      !other.modes.some((mode) => binding.modes.includes(mode))
    ) {
      continue
    }
    const hides = startsWith(other.chords, binding.chords)
    if (!hides && !startsWith(binding.chords, other.chords)) {
      continue
    }
    const keys = formatKeys(binding.chords)
    const otherKeys = formatKeys(other.chords)
    const reason =
      keys === otherKeys
        ? `these keys already run ${other.action}`
        : hides
          ? `they are the start of "${otherKeys}", which runs ${other.action}`
          : `they start with "${otherKeys}", which runs ${other.action}`
    throw new Error(
      `Cannot bind "${keys}" to ${binding.action} in ${binding.context}: ${reason}. Choose other keys or unbind ${other.action} first.`,
    )
  }
}

/** Creates an empty keymap. */
export function createKeymap(): Keymap {
  const actions: Action[] = []
  let bindings: ActiveBinding[] = []
  let chords: string[] = []
  /** The digits typed before each of the chords, then those after the last one. Empty: no count. */
  let counts: string[] = [""]
  let place = ""

  function find(id: string): Action {
    const action = actions.find((candidate) => candidate.id === id)
    if (!action) {
      throw new Error(`There is no action named "${id}". Check its spelling.`)
    }
    return action
  }

  function register(action: Action): void {
    if (actions.some((other) => other.id === action.id)) {
      throw new Error(`An action named "${action.id}" already exists. Choose another id.`)
    }
    const next = [...bindings]
    for (const binding of action.bindings) {
      const active = activate(action.id, binding)
      refuseConflict(active, next)
      next.push(active)
    }
    actions.push(action)
    bindings = next
  }

  function bind(id: string, binding: Binding): void {
    const active = activate(find(id).id, binding)
    refuseConflict(active, bindings)
    // In the place of its action, so that a remapped action keeps its place in the hints.
    const placeOf = (action: string) => actions.findIndex((candidate) => candidate.id === action)
    const after = bindings.findIndex((other) => placeOf(other.action) > placeOf(id))
    bindings.splice(after < 0 ? bindings.length : after, 0, active)
  }

  function unbind(id: string, context?: Context): void {
    find(id)
    bindings = bindings.filter(
      (binding) => binding.action !== id || (context !== undefined && binding.context !== context),
    )
  }

  /** Whether an action leaves its keys to another one, bound in one of the contexts around. */
  function isYielded(binding: ActiveBinding, mode: Mode, around: readonly Context[]): boolean {
    return (
      find(binding.action).yields?.() === true &&
      bindings.some(
        (other) =>
          around.includes(other.context) &&
          other.modes.includes(mode) &&
          (startsWith(other.chords, binding.chords) || startsWith(binding.chords, other.chords)),
      )
    )
  }

  function reachable(mode: Mode, focus: Focus): ActiveBinding[] {
    const found: ActiveBinding[] = []
    const contexts = contextsOf(focus)
    for (const [index, context] of contexts.entries()) {
      const own = bindings.filter(
        (binding) =>
          binding.context === context &&
          binding.modes.includes(mode) &&
          !found.some(
            (inner) =>
              startsWith(inner.chords, binding.chords) || startsWith(binding.chords, inner.chords),
          ) &&
          !isYielded(binding, mode, contexts.slice(index + 1)),
      )
      found.push(...own)
    }
    return found
  }

  /**
   * Whether a chord is a digit of a count. A count that is started takes every digit. Another one
   * starts with 1 to 9, unless a binding goes on with that digit, as `g1` does after `g`. That
   * holds where the binding does not work too, so that `g1` in a dialog leaves no count behind.
   */
  function isCounted(chord: string, mode: Mode): boolean {
    if (isTyping(mode) || !/^[0-9]$/.test(chord)) {
      return false
    }
    const next = [...chords, chord]
    return (
      (counts.at(-1) ?? "") !== "" ||
      (chord !== "0" && !bindings.some((binding) => startsWith(binding.chords, next)))
    )
  }

  function pending(): string {
    const typed: string[] = []
    for (const [index, digits] of counts.entries()) {
      typed.push(digits, chords[index] ?? "")
    }
    const together =
      chords.every((chord) => [...chord].length === 1) && formatKeys(chords) === chords.join("")
    return typed.filter((part) => part !== "").join(together ? "" : " ")
  }

  function reset(): void {
    chords = []
    counts = [""]
  }

  function handle(key: Key, mode: Mode, focus: Focus): KeyResult {
    const chord = chordOf(key)
    if (chord === null) {
      return { type: "passthrough" }
    }
    const contexts = contextsOf(focus)
    const nextPlace = [mode, ...contexts].join("\n")
    if (nextPlace !== place) {
      reset()
      place = nextPlace
    }

    if (chord === "escape" && pending() !== "") {
      reset()
      return { type: "cancelled" }
    }
    if (chords.length === 0 && isTyping(mode) && isPrintable(chord)) {
      return { type: "passthrough" }
    }
    if (isCounted(chord, mode)) {
      const digits = (counts.at(-1) ?? "") + chord
      counts = [...counts.slice(0, -1), String(Math.min(Number(digits), maxCount))]
      return { type: "pending" }
    }

    chords.push(chord)
    counts.push("")
    for (const [index, context] of contexts.entries()) {
      const matches = bindings.filter(
        (binding) =>
          binding.context === context &&
          binding.modes.includes(mode) &&
          startsWith(binding.chords, chords) &&
          !isYielded(binding, mode, contexts.slice(index + 1)),
      )
      if (matches.length === 0) {
        continue
      }
      // Conflicts are refused, so a complete match is the only one in its context.
      const match = matches.find((binding) => binding.chords.length === chords.length)
      if (!match) {
        return { type: "pending" }
      }
      const typed = counts.filter((digits) => digits !== "")
      const count = typed.reduce((times, digits) => Math.min(times * Number(digits), maxCount), 1)
      reset()
      find(match.action).run({ count, counted: typed.length > 0, mode, context })
      return { type: "handled", action: match.action }
    }

    const keys = pending()
    const single = chords.length === 1
    reset()
    return single && isTyping(mode) ? { type: "passthrough" } : { type: "unhandled", keys }
  }

  return {
    register,
    bind,
    unbind,
    actions: () => actions,
    bindings: () => bindings,
    reachable,
    handle,
    pending,
    reset,
  }
}
