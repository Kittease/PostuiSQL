// The macros of the editor: the keys of a register as text, what is recorded, and what is left to play.
// The rules are those of vim 9.1. Nothing is kept before a macro is recorded or played.
import { clusterAt, clusterEnd, type Key, type KeyName } from "tui"
import { chordOf, isPrintable } from "../keymap/keys.ts"
import { clusterCount, clustersOf, sharedStart } from "./graphemes.ts"
import type { VimMode } from "./vim.ts"

/**
 * What is around the name of a key that no character stands for, such as `ctrl+left`. Two of them are
 * before a text that was pasted. It is a control character, so that nobody types it.
 */
const mark = "\u0080"

/** The keys that a character stands for, as in vim. */
const keyCharacters: readonly (readonly [chord: string, character: string])[] = [
  ["space", " "],
  ["escape", "\x1b"],
  ["enter", "\r"],
  ["tab", "\t"],
  ["backspace", "\x7f"],
]

/** The letters whose character with Ctrl is that of another key: Backspace, Tab, Ctrl+j and Enter. */
const sharedLetters = "hijm"

/** A text as it is pasted: it is typed whole, and its brackets are not closed. */
function pastedKeys(text: string): string {
  return text === "" ? "" : `${mark}${mark}${text.replaceAll(mark, "")}${mark}`
}

/** The keys that put `text` in place of `before` and `after`, which are around the cursor. */
export function completedKeys(before: string, after: string, text: string): string {
  const same = sharedStart(before, text)
  // What is after the cursor goes first: Backspace between two quotes would delete both.
  const erased =
    `${mark}delete${mark}`.repeat(clusterCount(after)) + "\x7f".repeat(clusterCount(before) - same)
  return erased + pastedKeys(clustersOf(text).slice(same).join(""))
}

/** The keys that were typed, as a register has them. Empty for what is no key press. */
export function textOfKey(key: Key): string {
  if (key.name === "paste") {
    return pastedKeys(key.text)
  }
  const chord = chordOf(key)
  if (chord === null) {
    return ""
  }
  const named = keyCharacters.find(([name]) => name === chord)
  if (named !== undefined) {
    return named[1]
  }
  if (isPrintable(chord) || key.text === chord) {
    return chord
  }
  const letter = /^ctrl\+([a-z])$/.exec(chord)?.[1]
  return letter === undefined || sharedLetters.includes(letter)
    ? `${mark}${chord}${mark}`
    : String.fromCharCode(letter.charCodeAt(0) - 96)
}

function press(name: KeyName, text: string, ctrl: boolean, alt: boolean, shift: boolean): Key {
  return {
    name,
    text,
    base: text === "" ? name : text,
    event: "press",
    ctrl,
    alt,
    shift,
    alone: true,
  }
}

/** The key of a chord, such as `ctrl+left`. A name that no key has gives one that does nothing. */
function keyOf(chord: string): Key {
  const parts = /^((?:(?:ctrl|alt|shift)\+)*)(.+)$/.exec(chord)
  const modifiers = parts?.[1] ?? ""
  const name = parts?.[2] ?? ""
  const isCharacter = name !== "" && clusterEnd(clusterAt(name, 0)) === name.length
  return press(
    isCharacter ? "char" : (name as KeyName),
    isCharacter ? name : "",
    modifiers.includes("ctrl"),
    modifiers.includes("alt"),
    modifiers.includes("shift"),
  )
}

/** A key read in a register, and where the next one starts. */
interface ReadKey {
  readonly key: Key
  readonly end: number
}

/**
 * Reads the key at an index of a register.
 *
 * @param lineBreak the key that a line break stands for. Those of a text that was yanked are no Enter.
 */
export function keyAt(text: string, index: number, lineBreak: "enter" | "down"): ReadKey {
  const character = text.charAt(index)
  if (character === mark) {
    const isPaste = text.charAt(index + 1) === mark
    const start = index + (isPaste ? 2 : 1)
    const found = text.indexOf(mark, start)
    const end = found < 0 ? text.length : found
    const inside = text.slice(start, end)
    return {
      key: isPaste ? press("paste", inside, false, false, false) : keyOf(inside),
      end: end + 1,
    }
  }
  if (character === "\n") {
    return { key: keyOf(lineBreak), end: index + 1 }
  }
  const named = keyCharacters.find(([, one]) => one === character)
  if (named !== undefined) {
    const isSpace = character === " "
    return {
      key: isSpace ? press("char", " ", false, false, false) : keyOf(named[0]),
      end: index + 1,
    }
  }
  const code = text.charCodeAt(index)
  if (code > 0 && code < 27) {
    return { key: keyOf(`ctrl+${String.fromCharCode(code + 96)}`), end: index + 1 }
  }
  const end = clusterEnd(clusterAt(text, index))
  return { key: press("char", text.slice(index, end), false, false, false), end }
}

/** The keys that are recorded, until `q`. */
export class Recording {
  /** The name that was typed after `q`: a capital adds to the register. */
  readonly name: string
  /** The keys of the commands that are complete. */
  #text = ""
  /** Those of the one being typed, which are dropped if they turn out to be for the app. */
  #pending = ""
  /** The mode after the last key. */
  #mode: VimMode

  constructor(name: string, mode: VimMode) {
    this.name = name
    this.#mode = mode
  }

  /** What the register gets. As in vim, a count or a name before the last `q` is in it. */
  get text(): string {
    return this.#text + this.#pending
  }

  /**
   * To call before the editor takes a key.
   *
   * @param isFirst whether it starts a command: what was typed before and is not complete was dropped.
   */
  before(mode: VimMode, isFirst: boolean): void {
    if (isFirst) {
      this.#pending = ""
    }
    if (mode === "normal" && this.#mode !== "normal") {
      // The mouse or a run left the mode without a key. Played again, what follows must not be typed.
      this.#text += "\x1b"
    }
    this.#mode = mode
  }

  /** Adds what the editor used, which ends a command unless more keys are needed. */
  add(keys: string, mode: VimMode, isComplete: boolean): void {
    this.#pending += keys
    if (isComplete) {
      this.#text += this.#pending
      this.#pending = ""
    }
    this.#mode = mode
  }

  /** Forgets the keys of a command that the editor had no use for. */
  drop(): void {
    this.#pending = ""
  }
}

/** What is recorded, and the last macro played. Editors that share one go on with what another records. */
export class Macros {
  recording: Recording | undefined
  /** The name of the register that `@@` plays. */
  last: string | undefined
}

/** The most macros that one `@` plays: one that calls itself without end must not fill the memory. */
export const maxPlays = 100_000

/** A register that is played, as many times as its count. */
interface Play {
  readonly text: string
  at: number
  left: number
}

/** What is left to play: a macro, and those that it plays itself, the innermost one last. */
export class Playing {
  /** The name of the register that the user asked for. */
  readonly name: string
  #plays: Play[] = []
  #count = 0

  constructor(name: string) {
    this.name = name
  }

  /** Whether more was played than one `@` may. */
  get isTooLong(): boolean {
    return this.#count > maxPlays
  }

  /** Plays a text before what is left. */
  start(text: string, count: number): void {
    const last = this.#plays.at(-1)
    if (last !== undefined && last.left <= 1 && last.at >= last.text.length) {
      // A macro that ends by calling itself takes no more memory each time.
      this.#plays.pop()
    }
    this.#count++
    this.#plays.push({ text, at: 0, left: count })
  }

  /** The next key, or undefined at the end. */
  next(lineBreak: "enter" | "down"): Key | undefined {
    for (;;) {
      const play = this.#plays.at(-1)
      if (play === undefined) {
        return undefined
      }
      if (play.at < play.text.length) {
        const { key, end } = keyAt(play.text, play.at, lineBreak)
        play.at = end
        return key
      }
      play.left--
      play.at = 0
      if (play.left <= 0 || play.text === "") {
        this.#plays.pop()
      } else {
        this.#count++
      }
    }
  }
}
