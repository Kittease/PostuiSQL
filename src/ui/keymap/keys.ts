// Keys as text. A chord is one key press written in a canonical form: "g", "G", "ctrl+w",
// "alt+shift+x", "enter", "space". Modifiers are always in the order ctrl, alt, shift.
import type { Key } from "tui"

const namedKeys: readonly string[] = [
  "space",
  "enter",
  "tab",
  "backspace",
  "delete",
  "insert",
  "escape",
  "up",
  "down",
  "left",
  "right",
  "home",
  "end",
  "pageup",
  "pagedown",
  "f1",
  "f2",
  "f3",
  "f4",
  "f5",
  "f6",
  "f7",
  "f8",
  "f9",
  "f10",
  "f11",
  "f12",
]

function write(key: string, ctrl: boolean, alt: boolean, shift: boolean): string {
  return `${ctrl ? "ctrl+" : ""}${alt ? "alt+" : ""}${shift ? "shift+" : ""}${key}`
}

/**
 * The chord of a key, or null for what is not a key press: a release, a paste, the mouse, a
 * modifier on its own. A chord is the same whether or not the terminal reports Shift.
 */
export function chordOf(key: Key): string | null {
  if (key.event === "release") {
    return null
  }
  if (key.name === "newline") {
    // Most terminals send Ctrl+J as a line feed. The other newlines are Enter with a modifier.
    return key.newline === "lf"
      ? write("j", true, key.alt, key.shift)
      : write("enter", key.ctrl, key.alt, key.shift)
  }
  if (key.name !== "char") {
    return namedKeys.includes(key.name) ? write(key.name, key.ctrl, key.alt, key.shift) : null
  }
  if (key.text === "") {
    return null
  }
  const text = key.text === " " ? "space" : key.text
  if (!key.ctrl && !key.alt) {
    return key.shift && text !== "space" ? text.toUpperCase() : text
  }
  const lower = text.toLowerCase()
  return write(lower, key.ctrl, key.alt, key.shift || lower !== text)
}

/** Whether a chord types a character, so that a text field would insert it. */
export function isPrintable(chord: string): boolean {
  return chord === "space" || [...chord].length === 1
}

/** The text a key adds to a field: the characters it types, a paste, or nothing. */
export function typedText(key: Key): string {
  if (key.name === "paste") {
    return key.text
  }
  const chord = chordOf(key)
  return chord !== null && isPrintable(chord) ? (chord === "space" ? " " : chord) : ""
}

function parseWord(word: string): string[] {
  const match = /^((?:(?:ctrl|alt|shift)\+)+)(.+)$/i.exec(word)
  if (!match) {
    if (/^[a-z]{2,}\+/i.test(word)) {
      throw new Error(
        `"${word}" is not a key. Use ctrl, alt or shift before a "+", and put spaces between keys pressed one after the other.`,
      )
    }
    const name = word.toLowerCase()
    return namedKeys.includes(name) ? [name] : [...word]
  }
  const modifiers = (match[1] ?? "").toLowerCase()
  const key = match[2] ?? ""
  const ctrl = modifiers.includes("ctrl")
  const alt = modifiers.includes("alt")
  const shift = modifiers.includes("shift")
  const lower = key.toLowerCase()
  const named = namedKeys.includes(lower)
  if (!named && [...key].length !== 1) {
    throw new Error(`"${word}" is not a key: "${key}" is neither one character nor a key name.`)
  }
  if (!ctrl && !alt && (!named || lower === "space")) {
    if (named || lower === key.toUpperCase()) {
      throw new Error(`"${word}" cannot be recognised. Write the character it types instead.`)
    }
    return [key.toUpperCase()]
  }
  // As in vim, Ctrl ignores the case of a letter and Alt does not.
  return [write(lower, ctrl, alt, shift || (!ctrl && !named && lower !== key))]
}

/**
 * Reads a key sequence such as `gg`, `g1`, `ctrl+w h` or `enter` into its chords. Characters
 * may be written together; a key with a name or a modifier stands between spaces. Throws when
 * the text names no key.
 */
export function parseKeys(text: string): string[] {
  const chords: string[] = []
  for (const word of text.split(/\s+/)) {
    if (word !== "") {
      chords.push(...parseWord(word))
    }
  }
  if (chords.length === 0) {
    throw new Error("A key sequence is empty. Name at least one key.")
  }
  return chords
}

/** Writes chords the way `parseKeys` reads them: `gg`, `ctrl+w h`. */
export function formatKeys(chords: readonly string[]): string {
  const together = chords.join("")
  const compact =
    chords.every((chord) => [...chord].length === 1) &&
    !namedKeys.includes(together.toLowerCase()) &&
    !/^[a-z]{2,}\+/i.test(together)
  return compact ? together : chords.join(" ")
}

/** The keys whose usual name is not their own with a capital. */
const shortNames: Readonly<Record<string, string>> = {
  escape: "Esc",
  delete: "Del",
  insert: "Ins",
  pageup: "PgUp",
  pagedown: "PgDn",
}

function displayChord(chord: string): string {
  const match = /^((?:(?:ctrl|alt|shift)\+)*)(.+)$/.exec(chord)
  const key = match?.[2] ?? chord
  const modifiers = (match?.[1] ?? "").split("+").filter((modifier) => modifier !== "")
  const capital = (word: string) => word.slice(0, 1).toUpperCase() + word.slice(1)
  const name = namedKeys.includes(key) ? (shortNames[key] ?? capital(key)) : key
  return [...modifiers.map(capital), name].join("+")
}

/** Writes chords for the user to read: `gg`, `Ctrl+w h`, `Shift+Tab`, `Esc`. */
export function displayKeys(chords: readonly string[]): string {
  const separator = chords.every((chord) => [...chord].length === 1) ? "" : " "
  return chords.map(displayChord).join(separator)
}
