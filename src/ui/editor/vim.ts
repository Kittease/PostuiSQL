// Modal editing: turns key presses into motions and edits of a text buffer. Its keys are data, in
// `vimCommands`, so that the help can list them and the configuration can change them.
import type { Key } from "tui"
import type { Clipboard } from "../../core/index.ts"
import type { Statement } from "../../sql/statements.ts"
import type { Token } from "../../sql/tokenizer.ts"
import type { ActiveBinding, Mode } from "../keymap/keymap.ts"
import { chordOf, formatKeys, parseKeys } from "../keymap/keys.ts"
import type { Position, Range, SelectionMode, TextBuffer } from "./buffer.ts"
import { cellAt, clusterCount, clustersOf } from "./graphemes.ts"
import {
  blockBackward,
  blockForward,
  bottom,
  type CharacterFind,
  down,
  type FindStyle,
  indentOf,
  left,
  lineEnd,
  lineStart,
  lineText,
  type Motion,
  type MotionTarget,
  type OperatorName,
  right,
  top,
  up,
  wordBackward,
  wordEnd,
  wordForward,
} from "./motions.ts"
import {
  blockObject,
  type ObjectTarget,
  paragraphObject,
  quoteObject,
  statementObject,
  type TextObject,
  wordObject,
} from "./objects.ts"
import {
  type Covered,
  coveredBetween,
  coveredBySelection,
  coveredLines,
  deleteCovered,
  put,
  Register,
} from "./operators.ts"
import { backtick, isInEmptyPair, pairedTyping } from "./pairs.ts"
import {
  findCharacter,
  matchesInLine,
  repeatFind,
  reverseFind,
  searchBackward,
  searchForward,
} from "./search.ts"

/** The modes of the editor. In visual mode, `buffer.selection` says if whole lines are selected. */
export type VimMode = Exclude<Mode, "command">

/** Keys that run a command, written as `parseKeys` reads them, and the modes they work in. */
export interface VimBinding {
  keys: string
  modes: readonly VimMode[]
}

interface VimCommandBase {
  /** A stable name that configuration refers to, such as `editor.word-forward`. */
  id: string
  /** What it does, in a few words, for the help. */
  description: string
  bindings: readonly VimBinding[]
}

/** A command that moves the cursor. */
export interface VimMotionCommand extends VimCommandBase {
  kind: "motion"
  motion: Motion
  /** Set when the next key is the character to look for, which the motion gets as `find`. */
  find?: FindStyle
  /** `new` when a pattern is typed first, up to Enter; `repeat` when the last one is used. */
  search?: "new" | "repeat"
}

/** A command that is given the character typed after its keys: a line break for Enter. */
export interface VimCharacterCommand extends VimCommandBase {
  kind: "character"
  run: (vim: Vim, character: string, count: number | undefined) => void
}

/**
 * Something the editor does when its keys are pressed: moves the cursor (`motion`), acts on the
 * text that the next motion covers (`operator`), tells an operator or the selection what to take
 * (`object`), uses the next character (`character`), or anything else (`action`, which is given the
 * count typed before it).
 */
export type VimCommand =
  | VimMotionCommand
  | VimCharacterCommand
  | (VimCommandBase & { kind: "object"; object: TextObject })
  | (VimCommandBase & { kind: "operator"; operator: OperatorName })
  | (VimCommandBase & { kind: "action"; run: (vim: Vim, count: number | undefined) => void })

/** What an editor uses besides its text. */
export interface VimOptions {
  /** Where yanked text is copied for other programs. */
  clipboard?: Clipboard
  /** Told when that copy fails. The register has the text all the same. */
  onClipboardError?: (error: unknown) => void
  /** Give the same one to several editors to yank in one and put in another. */
  register?: Register
  /**
   * What the `=` operator does: formats the whole lines of `lines`, by editing the buffer. The
   * edits are one undo step, and the cursor then goes to the first of the lines. Without it, `=`
   * changes nothing.
   */
  format?: (buffer: TextBuffer, lines: Range) => void
  /**
   * The lines that `==` formats when it is typed on `lines`, which are several with a count. Without
   * it, those same lines.
   */
  linesToFormat?: (buffer: TextBuffer, lines: Range) => Range
  /** The statements of the text, which `is` and `as` cover. Without it, they cover nothing. */
  statements?: (buffer: TextBuffer) => readonly Statement[]
  /**
   * The keys in force in a mode, where `action` is the id of a command. They are read at each key,
   * so the user can change them while the editor is open. Without it, the commands have their
   * default keys.
   */
  bindings?: (mode: VimMode) => readonly ActiveBinding[]
  /** Whether to close the brackets and the quotes that are typed, read at each key. Not without it. */
  autoPairs?: () => boolean
  /** The tokens of the text as it is, or null when it is not SQL: its pairs are not closed then. */
  tokens?: () => readonly Token[] | null
  /** Whether backticks quote the names of this SQL, and so are closed too. Not unless given. */
  quotesWithBackticks?: () => boolean
  /** Scrolls the text by a number of lines, up when it is negative. Without it, nothing scrolls. */
  scroll?: (distance: number) => void
}

/**
 * What became of a key.
 * - `handled`: the editor used it.
 * - `pending`: it is part of a count, a sequence or a search pattern; `Vim.pending` and
 *   `Vim.prompt` say what was typed.
 * - `unhandled`: the editor has no use for `keys`, which are all those typed since the last
 *   command, count included. The panel can give them to the keymap, in order.
 */
export type VimResult =
  { type: "handled" } | { type: "pending" } | { type: "unhandled"; keys: readonly Key[] }

const moving: readonly VimMode[] = ["normal", "visual"]
const always: readonly VimMode[] = ["normal", "visual", "insert"]

function motion(
  id: string,
  description: string,
  keys: string,
  move: Motion,
  namedKey?: string,
): VimCommand {
  const bindings: VimBinding[] = [{ keys, modes: moving }]
  if (namedKey !== undefined) {
    bindings.push({ keys: namedKey, modes: always })
  }
  return { kind: "motion", id: `editor.${id}`, description, bindings, motion: move }
}

function find(id: string, description: string, keys: string, style: FindStyle): VimCommand {
  const bindings = [{ keys, modes: moving }]
  const motion = findCharacter
  return { kind: "motion", id: `editor.${id}`, description, bindings, motion, find: style }
}

function search(
  id: string,
  description: string,
  keys: string,
  motion: Motion,
  pattern: "new" | "repeat",
): VimCommand {
  const bindings = [{ keys, modes: moving }]
  return { kind: "motion", id: `editor.${id}`, description, bindings, motion, search: pattern }
}

function action(
  id: string,
  description: string,
  keys: string,
  modes: readonly VimMode[],
  run: (vim: Vim, count: number | undefined) => void,
): VimCommand {
  return { kind: "action", id: `editor.${id}`, description, bindings: [{ keys, modes }], run }
}

function operator(name: OperatorName, description: string, keys: string): VimCommand {
  const bindings: VimBinding[] = [{ keys, modes: moving }]
  return { kind: "operator", id: `editor.${name}`, description, bindings, operator: name }
}

/**
 * A text object. Its keys are bound in visual mode, and work after an operator too: bound in normal
 * mode, `iw` would hide the `i` that inserts.
 */
function object(id: string, description: string, keys: string, covers: TextObject): VimCommand {
  const bindings = keys.split(" ").map((one): VimBinding => ({ keys: one, modes: ["visual"] }))
  return { kind: "object", id: `editor.${id}`, description, bindings, object: covers }
}

/** The text objects, whose keys give way to those of the other commands. */
export const objectCommands: readonly VimCommand[] = [
  object("inner-word", "the word, or the blanks", "iw", wordObject(false, false)),
  object("a-word", "the word with its blanks", "aw", wordObject(false, true)),
  object("inner-big-word", "the text between blanks", "iW", wordObject(true, false)),
  object("a-big-word", "the text between blanks, with them", "aW", wordObject(true, true)),
  object("inner-statement", "the statement that would run", "is", statementObject(false)),
  object("a-statement", "the statement with its semicolon", "as", statementObject(true)),
  object("inner-paragraph", "the lines up to a blank one", "ip", paragraphObject(false)),
  object("a-paragraph", "the lines and the blank ones after", "ap", paragraphObject(true)),
  object("inner-parentheses", "what is in ( )", "i( i) ib", blockObject("(", ")", false)),
  object("a-parentheses", "( ) and what is in them", "a( a) ab", blockObject("(", ")", true)),
  object("inner-brackets", "what is in [ ]", "i[ i]", blockObject("[", "]", false)),
  object("a-brackets", "[ ] and what is in them", "a[ a]", blockObject("[", "]", true)),
  object("inner-braces", "what is in { }", "i{ i} iB", blockObject("{", "}", false)),
  object("a-braces", "{ } and what is in them", "a{ a} aB", blockObject("{", "}", true)),
  object("inner-angles", "what is in < >", "i< i>", blockObject("<", ">", false)),
  object("a-angles", "< > and what is in them", "a< a>", blockObject("<", ">", true)),
  object("inner-quotes", "what is in ' '", "i'", quoteObject("'", false)),
  object("a-quotes", "' ' with its blanks", "a'", quoteObject("'", true)),
  object("inner-double-quotes", 'what is in " "', 'i"', quoteObject('"', false)),
  object("a-double-quotes", '" " with its blanks', 'a"', quoteObject('"', true)),
  object("inner-backticks", "what is in backticks", "i`", quoteObject("`", false)),
  object("a-backticks", "the backticks with their blanks", "a`", quoteObject("`", true)),
]

/** The other commands of the editor with their default keys, in the order the help shows them. */
export const vimCommands: readonly VimCommand[] = [
  motion("left", "move left", "h", left, "left"),
  motion("down", "move down", "j", down, "down"),
  motion("up", "move up", "k", up, "up"),
  motion("right", "move right", "l", right, "right"),
  motion("word-forward", "go to the next word", "w", wordForward),
  motion("word-backward", "go to the previous word", "b", wordBackward),
  motion("word-end", "go to the end of the word", "e", wordEnd),
  motion("line-start", "go to the start of the line", "0", lineStart, "home"),
  motion("line-text", "go to the first character of the line", "^", lineText),
  motion("line-end", "go to the end of the line", "$", lineEnd, "end"),
  motion("top", "go to the first line, or to a line number", "gg", top),
  motion("bottom", "go to the last line, or to a line number", "G", bottom),
  motion("block-backward", "go to the previous blank line", "{", blockBackward),
  motion("block-forward", "go to the next blank line", "}", blockForward),
  find("find", "go to a character in the line", "f", { backward: false, till: false }),
  find("find-back", "go back to a character in the line", "F", { backward: true, till: false }),
  find("till", "go just before a character in the line", "t", { backward: false, till: true }),
  find("till-back", "go back to just after a character", "T", { backward: true, till: true }),
  motion("find-repeat", "find the same character again", ";", repeatFind),
  motion("find-reverse", "find the same character the other way", ",", reverseFind),
  search("search", "search for text", "/", searchForward, "new"),
  search("search-next", "go to the next match in the text", "n", searchForward, "repeat"),
  search("search-previous", "go to the previous match in the text", "N", searchBackward, "repeat"),
  operator("delete", "delete what a motion covers (twice: lines)", "d"),
  operator("change", "replace what a motion covers (twice: lines)", "c"),
  operator("yank", "copy what a motion covers (twice: lines)", "y"),
  operator("format", "format lines of a motion (twice: statement)", "="),
  action("delete-character", "delete the character under the cursor", "x", moving, (vim, count) =>
    vim.deleteCharacters(count),
  ),
  {
    kind: "character",
    id: "editor.replace",
    description: "replace the character, or those selected",
    bindings: [{ keys: "r", modes: moving }],
    run: (vim, character, count) => vim.replaceCharacters(character, count),
  },
  action("put-after", "paste after the cursor", "p", ["normal"], (vim, count) =>
    vim.put("after", count),
  ),
  action("put-before", "paste before the cursor", "P", ["normal"], (vim, count) =>
    vim.put("before", count),
  ),
  action("undo", "undo", "u", ["normal"], (vim, count) => vim.undo(count)),
  action("redo", "redo", "ctrl+r", ["normal"], (vim, count) => vim.redo(count)),
  action("insert", "insert before the cursor", "i", ["normal"], (vim) => vim.startInsert()),
  action("append", "insert after the cursor", "a", ["normal"], (vim) => {
    const { line, column } = vim.buffer.cursor
    vim.startInsert({ line, column: column + 1 })
  }),
  action("insert-line-start", "insert at the start of the line", "I", ["normal"], (vim) => {
    const { line } = vim.buffer.cursor
    vim.startInsert({ line, column: indentOf(vim.buffer.lines[line] ?? "") })
  }),
  action("append-line-end", "insert at the end of the line", "A", ["normal"], (vim) => {
    const { line } = vim.buffer.cursor
    vim.startInsert({ line, column: vim.buffer.lineLength(line) })
  }),
  action("open-below", "insert on a new line below", "o", ["normal"], (vim) => {
    const { line } = vim.buffer.cursor
    vim.startInsert()
    vim.buffer.insert({ line, column: vim.buffer.lineLength(line) }, "\n")
  }),
  action("open-above", "insert on a new line above", "O", ["normal"], (vim) => {
    const { line } = vim.buffer.cursor
    vim.startInsert()
    vim.buffer.insert({ line, column: 0 }, "\n")
    vim.buffer.moveTo({ line, column: 0 })
  }),
  // Vim scrolls down with Ctrl+e, which opens $EDITOR here, or with Ctrl+x Ctrl+e while typing.
  action("scroll-down", "scroll down a line", "ctrl+x ctrl+e", always, (vim, count) =>
    vim.scroll(count ?? 1),
  ),
  action("scroll-up", "scroll up a line", "ctrl+y", always, (vim, count) =>
    vim.scroll(-(count ?? 1)),
  ),
  action("visual", "select characters", "v", moving, (vim) => vim.toggleVisual("character")),
  action("visual-line", "select lines", "V", moving, (vim) => vim.toggleVisual("line")),
  action("leave-visual", "stop selecting", "escape", ["visual"], (vim) => vim.leaveVisual()),
  action("leave-insert", "go back to normal mode", "escape", ["insert"], (vim) =>
    vim.leaveInsert(),
  ),
  action("new-line", "break the line", "enter", ["insert"], (vim) => vim.insertText("\n")),
  action("delete-before", "delete the character before", "backspace", ["insert"], (vim) =>
    vim.deleteBefore(),
  ),
  action("delete-after", "delete the character after", "delete", ["insert"], ({ buffer }) => {
    const { line, column } = buffer.cursor
    const end =
      column < buffer.lineLength(line)
        ? { line, column: column + 1 }
        : { line: line + 1, column: 0 }
    buffer.delete({ start: buffer.cursor, end })
  }),
]

/** Enough for any text, and far from where numbers lose precision. */
const maxCount = 999_999_999

/** One sequence of keys and what it runs. */
interface Entry {
  chords: readonly string[]
  modes: readonly VimMode[]
  command: VimCommand
}

/** An operator that waits for a motion, with the count and the keys typed before that. */
interface PendingOperator {
  id: string
  name: OperatorName
  count: number | undefined
  chords: readonly string[]
}

/** The count of `2d3w`: six words. */
function multiplied(a: number | undefined, b: number | undefined): number | undefined {
  return a === undefined && b === undefined ? undefined : Math.min(maxCount, (a ?? 1) * (b ?? 1))
}

function startsWith(chords: readonly string[], start: readonly string[]): boolean {
  return start.every((chord, index) => chord === chords[index])
}

function isVimMode(mode: Mode): mode is VimMode {
  return mode !== "command"
}

/** What a key types, or undefined for a key that types nothing. */
function typedText(key: Key): string | undefined {
  if (key.name !== "char" || key.ctrl || key.alt) {
    return undefined
  }
  const chord = chordOf(key)
  return chord === "space" ? " " : (chord ?? undefined)
}

/**
 * The modes of the editor over one buffer. Give it each key with `handle`.
 *
 * In normal mode the cursor stays on a character; in the other modes it may also stand after the
 * last one of a line. Everything typed between entering insert mode and leaving it is one undo
 * step, unless a motion key such as an arrow splits it.
 */
export class Vim {
  readonly buffer: TextBuffer
  /** What `p` and `P` put: the last text yanked or deleted. */
  readonly register: Register
  #options: VimOptions
  #commands: ReadonlyMap<string, VimCommand>
  #defaults: readonly Entry[]
  #mode: VimMode = "normal"
  #operator: PendingOperator | undefined
  #count: number | undefined
  #chords: readonly string[] = []
  #keys: readonly Key[] = []
  /** The command whose keys are typed but that still needs a character or a pattern. */
  #reading: VimMotionCommand | VimCharacterCommand | undefined
  #prompt: string | undefined
  #find: CharacterFind | undefined
  #pattern: string | undefined
  #matchesShown = false
  #message: string | undefined
  /** The goal of vertical motions, and where the cursor must still be for it to hold. */
  #goal: { readonly cell: number; readonly line: number; readonly column: number } | undefined

  constructor(
    buffer: TextBuffer,
    commands: readonly VimCommand[] = [...vimCommands, ...objectCommands],
    options: VimOptions = {},
  ) {
    this.buffer = buffer
    this.register = options.register ?? new Register()
    this.#options = options
    this.#commands = new Map(commands.map((command) => [command.id, command]))
    this.#defaults = commands.flatMap((command) =>
      command.bindings.map(({ keys, modes }) => ({ chords: parseKeys(keys), modes, command })),
    )
  }

  /** The current mode, as the keymap names it: `command` while a search pattern is typed. */
  get mode(): Mode {
    return this.#prompt === undefined ? this.#mode : "command"
  }

  /** The search pattern being typed after `/`, or undefined when none is. */
  get prompt(): string | undefined {
    return this.#prompt
  }

  /** What to tell the user about the last key, such as a search that found nothing. */
  get message(): string | undefined {
    return this.#message
  }

  /** The counts and keys typed so far, such as `5g` or `2d3`, or an empty string. */
  get pending(): string {
    const operator = this.#operator
    const start =
      operator === undefined ? "" : `${operator.count ?? ""}${formatKeys(operator.chords)}`
    return `${start}${this.#count ?? ""}${formatKeys(this.#chords)}`
  }

  /**
   * The matches to highlight in a line: those of the pattern being typed, or else of the last
   * search. Escape in normal mode hides them until the next search.
   */
  matchesIn(line: number): readonly Range[] {
    const pattern = this.#prompt || (this.#matchesShown ? this.#pattern : undefined)
    return pattern === undefined ? [] : matchesInLine(this.buffer, line, pattern)
  }

  /** Takes a key. */
  handle(key: Key): VimResult {
    if (this.#mode === "insert" && key.name === "paste") {
      this.insertText(key.text)
      return { type: "handled" }
    }
    if (this.#prompt !== undefined && key.name === "paste") {
      // A pattern is one line, and a copied line often comes with its break.
      this.#prompt += key.text.split(/[\r\n]/)[0] ?? ""
      return { type: "pending" }
    }
    const chord = chordOf(key)
    if (chord === null) {
      return { type: "unhandled", keys: [key] }
    }
    this.#message = undefined
    if (chord === "escape" && this.#keys.length > 0) {
      this.reset()
      return { type: "handled" }
    }
    if (chord === "escape" && this.#mode === "normal" && this.#matchesShown) {
      this.#matchesShown = false
      return { type: "handled" }
    }
    const reading = this.#reading
    if (reading !== undefined) {
      return this.#prompt === undefined || reading.kind === "character"
        ? this.#readCharacter(reading, chord, key)
        : this.#readPattern(reading, this.#prompt, chord, key)
    }
    if (this.#mode !== "insert" && this.#countDigit(chord)) {
      this.#keys = [...this.#keys, key]
      return { type: "pending" }
    }
    return this.#handleChord(chord, key)
  }

  /** Drops the pending operator, count and keys, and the search pattern being typed. */
  reset(): void {
    this.#operator = undefined
    this.#reading = undefined
    this.#prompt = undefined
    this.#count = undefined
    this.#chords = []
    this.#keys = []
  }

  /** Goes back to normal mode with nothing pending, as when the focus goes elsewhere. */
  settle(): void {
    this.reset()
    this.leaveInsert()
    this.leaveVisual()
  }

  /**
   * Moves the cursor to the nearest place where the mode lets it be. The vertical motions that
   * follow keep to its column.
   */
  moveTo(position: Position): void {
    this.#goal = undefined
    const { line, column } = this.buffer.clamp(position)
    const last = this.buffer.lineLength(line) - (this.#mode === "normal" ? 1 : 0)
    this.buffer.moveTo({ line, column: Math.max(0, Math.min(column, last)) })
  }

  /**
   * Moves the cursor in any mode without a key, as the mouse does. What is selected follows it. In
   * insert mode, what is typed after it is another undo step.
   */
  goTo(position: Position): void {
    if (this.#mode !== "insert") {
      this.moveTo(position)
      return
    }
    this.buffer.endGroup()
    this.moveTo(position)
    this.buffer.beginGroup()
  }

  /**
   * Moves the cursor to another line in any mode without a key, as scrolling does. It goes back to
   * its column after shorter lines, as with `j` and `k`.
   */
  goToLine(line: number): void {
    const distance = line - this.buffer.cursor.line
    const move = distance > 0 ? down : up
    const target = move(this.buffer, { count: Math.abs(distance), goal: this.#currentGoal() })
    if (target !== undefined) {
      this.#go(target)
    }
  }

  /** Scrolls the text by a number of lines, up when it is negative. */
  scroll(distance: number): void {
    this.#options.scroll?.(distance)
  }

  /**
   * Enters insert mode at `position`, or at the cursor. Undo brings the cursor back to where it
   * was before.
   */
  startInsert(position: Position = this.buffer.cursor): void {
    this.buffer.clearSelection()
    this.buffer.beginGroup()
    this.#mode = "insert"
    this.moveTo(position)
  }

  /** Goes back to normal mode. As in vim, the cursor goes to the last character typed. */
  leaveInsert(): void {
    if (this.#mode !== "insert") {
      return
    }
    this.#mode = "normal"
    const { line, column } = this.buffer.cursor
    this.moveTo({ line, column: column - 1 })
    this.buffer.endGroup()
  }

  /** Puts text at the cursor. */
  insertText(text: string): void {
    this.buffer.insert(this.buffer.cursor, text)
  }

  /** Puts a character that was typed at the cursor, with the rules of the pairs. */
  #type(character: string): void {
    const { cursor } = this.buffer
    const typing = pairedTyping(this.buffer, (typed) => this.#pairTokens(typed), character)
    if (typing === null) {
      this.insertText(character)
      return
    }
    if (typing.kind === "close") {
      this.insertText(character + typing.closing)
    }
    this.buffer.moveTo({ line: cursor.line, column: cursor.column + 1 })
  }

  /** The tokens that tell where the pairs of a character are closed, or null when they are not. */
  #pairTokens(character: string): readonly Token[] | null {
    const { autoPairs, tokens, quotesWithBackticks } = this.#options
    if (autoPairs?.() !== true || (character === backtick && quotesWithBackticks?.() !== true)) {
      return null
    }
    return tokens?.() ?? null
  }

  /** Deletes the character before the cursor, or the line break, or both sides of an empty pair. */
  deleteBefore(): void {
    const { buffer } = this
    const { line, column } = buffer.cursor
    if (column === 0) {
      const start = { line: line - 1, column: line > 0 ? buffer.lineLength(line - 1) : 0 }
      buffer.delete({ start, end: buffer.cursor })
      return
    }
    const isPair = isInEmptyPair(buffer, (opening) => this.#pairTokens(opening))
    buffer.delete({
      start: { line, column: column - 1 },
      end: { line, column: isPair ? column + 1 : column },
    })
  }

  /** Selects from the cursor, or changes what is selected. Leaves visual mode if it is the same. */
  toggleVisual(selection: SelectionMode): void {
    if (this.#mode === "visual" && this.buffer.selection?.mode === selection) {
      this.leaveVisual()
      return
    }
    this.#mode = "visual"
    this.buffer.select(selection)
  }

  /** Drops the selection and goes back to normal mode. */
  leaveVisual(): void {
    if (this.#mode !== "visual") {
      return
    }
    this.#mode = "normal"
    this.buffer.clearSelection()
    this.moveTo(this.buffer.cursor)
  }

  /** Deletes the selection, or `count` characters from the cursor, inside its line. */
  deleteCharacters(count: number | undefined): void {
    if (this.#mode === "visual") {
      this.#operateOnSelection("delete")
    } else {
      this.#operateOnMotion("delete", right(this.buffer, { count, goal: this.#currentGoal() }))
    }
  }

  /**
   * Puts `character` in place of each one that is selected, or of `count` ones from the cursor. As in
   * vim, it does nothing when the line has fewer, and a line break takes the place of them all. The
   * line breaks of a selection stay, and it has no use for another one.
   */
  replaceCharacters(character: string, count = 1): void {
    const { buffer } = this
    if (this.#mode === "visual") {
      const covered = coveredBySelection(buffer)
      this.leaveVisual()
      if (covered === undefined || character === "\n") {
        return
      }
      const { start, end, from } = covered
      const lines = buffer.textIn({ start, end }).split("\n")
      const text = lines.map((line) => character.repeat(clusterCount(line))).join("\n")
      this.moveTo(from)
      this.#asOneStep(() => {
        buffer.replace({ start, end }, text)
        return start
      })
      return
    }
    const { line, column } = buffer.cursor
    const last = column + count
    if (last > buffer.lineLength(line)) {
      return
    }
    const isBreak = character === "\n"
    this.#asOneStep(() => {
      const range = { start: { line, column }, end: { line, column: last } }
      buffer.replace(range, isBreak ? character : character.repeat(count))
      return isBreak ? { line: line + 1, column: 0 } : { line, column: last - 1 }
    })
  }

  /** Puts the register `count` times, after or before the cursor. */
  put(side: "after" | "before", count = 1): void {
    this.#asOneStep(() => put(this.buffer, this.register, side, count))
  }

  /** Puts another text in place of the whole one, as one undo step. The cursor stays in its place. */
  replaceText(text: string): void {
    const { cursor, end } = this.buffer
    this.#asOneStep(() => {
      this.buffer.replace({ start: { line: 0, column: 0 }, end }, text)
      return cursor
    })
  }

  /** Formats the whole text, as `gg=G` does, and goes back to normal mode. */
  formatAll(): void {
    this.settle()
    const { cursor, lines } = this.buffer
    this.#format(coveredLines(this.buffer, 0, lines.length - 1, cursor))
  }

  /** Reverses the last `count` steps, as far as there are. */
  undo(count = 1): void {
    for (let done = 0; done < count && this.buffer.undo(); done++) {}
    this.moveTo(this.buffer.cursor)
  }

  /** Applies the last `count` undone steps again, as far as there are. */
  redo(count = 1): void {
    for (let done = 0; done < count && this.buffer.redo(); done++) {}
    this.moveTo(this.buffer.cursor)
  }

  /** Adds a digit to the count. Returns false for any other key, and for a `0` that is a motion. */
  #countDigit(chord: string): boolean {
    if (this.#chords.length > 0 || !/^\d$/.test(chord)) {
      return false
    }
    if (chord === "0" && this.#count === undefined) {
      return false
    }
    this.#count = Math.min(maxCount, (this.#count ?? 0) * 10 + Number(chord))
    return true
  }

  /** The keys in force in a mode and what they run. */
  #entries(mode: VimMode): readonly Entry[] {
    const bindings = this.#options.bindings?.(mode)
    const entries =
      bindings === undefined
        ? this.#defaults
        : bindings.flatMap(({ action, chords, modes }) => {
            const command = this.#commands.get(action)
            return command === undefined
              ? []
              : [{ chords, modes: modes.filter(isVimMode), command }]
          })
    return entries.filter(({ modes }) => modes.includes(mode))
  }

  /** The keys that do something now: those of the mode, or what an operator can act on. */
  #usable(): readonly Entry[] {
    const entries = this.#entries(this.#mode)
    const operator = this.#operator
    if (operator === undefined) {
      return entries
    }
    // A motion, the operator again, or a text object, which has its keys in visual mode.
    return [
      ...entries.filter(({ command }) => command.kind === "motion" || command.id === operator.id),
      ...this.#entries("visual").filter(({ command }) => command.kind === "object"),
    ]
  }

  #handleChord(chord: string, key: Key): VimResult {
    const chords = [...this.#chords, chord]
    const keys = [...this.#keys, key]
    const operator = this.#operator
    const usable = this.#usable()
    const candidates = usable.filter((entry) => startsWith(entry.chords, chords))
    const match = candidates.find((entry) => entry.chords.length === chords.length)
    if (match !== undefined) {
      const { command } = match
      if (
        command.kind === "character" ||
        (command.kind === "motion" && (command.find || command.search === "new"))
      ) {
        this.#chords = chords
        this.#keys = keys
        this.#reading = command
        this.#prompt = command.kind === "motion" && command.search === "new" ? "" : undefined
        return { type: "pending" }
      }
      if (command.kind === "operator" && operator === undefined && this.#mode === "normal") {
        this.#operator = { id: command.id, name: command.operator, count: this.#count, chords }
        this.#count = undefined
        this.#chords = []
        this.#keys = keys
        return { type: "pending" }
      }
      return this.#complete(command)
    }
    if (candidates.length > 0) {
      this.#chords = chords
      this.#keys = keys
      return { type: "pending" }
    }
    const isObject =
      this.#chords.length > 0 &&
      usable.some(
        (entry) => entry.command.kind === "object" && startsWith(entry.chords, this.#chords),
      )
    this.reset()
    if (operator !== undefined || isObject) {
      // As in vim, the key only cancels the operator: the `q` of `dq` must not quit the app. Nor must
      // that of `viq`, where the selection stays.
      return { type: "handled" }
    }
    const text = this.#mode === "insert" ? typedText(key) : undefined
    if (text !== undefined) {
      this.#type(text)
      return { type: "handled" }
    }
    return { type: "unhandled", keys }
  }

  /** Takes the key after `f`, `F`, `t`, `T` or `r`. */
  #readCharacter(
    command: VimMotionCommand | VimCharacterCommand,
    chord: string,
    key: Key,
  ): VimResult {
    const character = chord === "tab" ? "\t" : typedText(key)
    if (command.kind === "character" && (character !== undefined || chord === "enter")) {
      const count = this.#count
      this.reset()
      command.run(this, character ?? "\n", count)
      return { type: "handled" }
    }
    if (character === undefined || command.kind === "character" || command.find === undefined) {
      const keys = [...this.#keys, key]
      // Enter only cancels too: given back, it would run the statement.
      const isUsed = this.#operator !== undefined || chord === "enter"
      this.reset()
      return isUsed ? { type: "handled" } : { type: "unhandled", keys }
    }
    const { backward, till } = command.find
    this.#find = { character, backward, till }
    return this.#complete(command)
  }

  /** Takes a key while a search pattern is typed. */
  #readPattern(command: VimMotionCommand, typed: string, chord: string, key: Key): VimResult {
    if (chord === "enter") {
      // As in vim, an empty pattern stands for the last one.
      this.#pattern = typed || this.#pattern
      return this.#complete(command)
    }
    if (chord === "backspace") {
      if (typed === "") {
        this.reset()
        return { type: "handled" }
      }
      this.#prompt = clustersOf(typed).slice(0, -1).join("")
      return { type: "pending" }
    }
    const text = typedText(key)
    if (text === undefined) {
      return { type: "unhandled", keys: [key] }
    }
    this.#prompt = typed + text
    return { type: "pending" }
  }

  /** Runs a command that has all it needs, with the operator and the count typed before it. */
  #complete(command: VimCommand): VimResult {
    const operator = this.#operator
    const count = this.#count
    this.reset()
    if (operator === undefined) {
      this.#run(command, count)
    } else {
      this.#runOperator(operator, command, count)
    }
    return { type: "handled" }
  }

  #run(command: VimCommand, count: number | undefined): void {
    if (command.kind === "action") {
      command.run(this, count)
      return
    }
    if (command.kind === "operator") {
      this.#operateOnSelection(command.operator)
      return
    }
    if (command.kind === "character") {
      // It runs once its character is read.
      return
    }
    if (command.kind === "object") {
      this.#select(this.#objectOf(command.object, count))
      return
    }
    const target = this.#targetOf(command, count)
    if (target === undefined) {
      return
    }
    this.#go(target)
  }

  #objectOf(object: TextObject, count: number | undefined): ObjectTarget | undefined {
    const { statements } = this.#options
    return object(this.buffer, {
      count,
      anchor: this.buffer.anchor,
      isLines: this.buffer.selection?.mode === "line",
      statements: () => statements?.(this.buffer) ?? [],
    })
  }

  /** Selects what a text object covers. As in vim, it also decides between characters and lines. */
  #select(target: ObjectTarget | undefined): void {
    if (target !== undefined) {
      this.buffer.select(target.span === "line" ? "line" : "character", target.start)
      this.moveTo(target.to)
    }
  }

  /** Goes to a target in any mode. */
  #go(target: MotionTarget): void {
    if (this.#mode !== "insert") {
      this.#follow(target)
      return
    }
    // As in vim, what is typed after the cursor has moved is another undo step.
    this.buffer.endGroup()
    this.#follow(target)
    this.buffer.beginGroup()
  }

  /** Where a motion leads. A search also sets the matches to show and the message. */
  #targetOf(
    command: VimMotionCommand,
    count: number | undefined,
    operator?: OperatorName,
  ): MotionTarget | undefined {
    const target = command.motion(this.buffer, {
      count,
      goal: this.#currentGoal(),
      find: this.#find,
      pattern: this.#pattern,
      operator,
    })
    if (command.search !== undefined) {
      this.#matchesShown = target !== undefined
      this.#message = target === undefined ? this.#notFound() : undefined
    }
    return target
  }

  #notFound(): string {
    return this.#pattern === undefined
      ? "There is no search to repeat. Type / and the text to look for."
      : `"${this.#pattern}" was not found.`
  }

  /**
   * Runs an operator on what `command` covers: a motion, a text object, or lines for the operator
   * again.
   */
  #runOperator(operator: PendingOperator, command: VimCommand, count: number | undefined): void {
    const total = multiplied(operator.count, count)
    if (command.kind === "motion") {
      this.#operateOnMotion(operator.name, this.#targetOf(command, total, operator.name))
      return
    }
    if (command.kind === "object") {
      const target = this.#objectOf(command.object, total)
      if (target !== undefined) {
        const { start, to, span } = target
        this.#operateOnMotion(operator.name, { to, span }, start)
      }
      return
    }
    const { cursor } = this.buffer
    const last = this.buffer.lines.length - 1
    const wanted = cursor.line + (total ?? 1) - 1
    // As in vim, `2dd` takes the lines there are, except on the last one, where it does nothing.
    if (cursor.line < last || wanted === last) {
      const covered = coveredLines(this.buffer, cursor.line, Math.min(wanted, last), cursor)
      this.#operate(operator.name, operator.name === "format" ? this.#widened(covered) : covered)
    }
  }

  /** Runs an operator up to `target`, or does nothing when the motion was not possible. */
  #operateOnMotion(
    name: OperatorName,
    target: MotionTarget | undefined,
    from: Position = this.buffer.cursor,
  ): void {
    if (target !== undefined) {
      this.#operate(name, coveredBetween(this.buffer, from, target, name))
    }
  }

  #operateOnSelection(name: OperatorName): void {
    if (name === "format") {
      this.buffer.select("line")
    }
    const covered = coveredBySelection(this.buffer)
    this.leaveVisual()
    if (covered !== undefined) {
      this.#operate(name, covered)
    }
  }

  #operate(name: OperatorName, covered: Covered): void {
    if (name === "format") {
      this.#format(covered)
      return
    }
    this.moveTo(covered.from)
    const kept = this.#keep(name, covered)
    if (name === "yank") {
      if (kept) {
        this.#copy()
      }
    } else if (name === "change") {
      this.startInsert()
      this.buffer.delete(covered)
    } else {
      this.#asOneStep(() => {
        deleteCovered(this.buffer, covered)
        return covered.mode === "line" ? this.#textStart(covered.start.line) : covered.start
      })
    }
  }

  /** What `==` formats when it is typed on the lines of `covered`. */
  #widened(covered: Covered): Covered {
    const { linesToFormat } = this.#options
    if (linesToFormat === undefined) {
      return covered
    }
    const { start, end } = linesToFormat(this.buffer, { start: covered.start, end: covered.end })
    return coveredLines(this.buffer, start.line, end.line, covered.from)
  }

  #format({ start, end, from }: Covered): void {
    const { format } = this.#options
    if (format === undefined) {
      return
    }
    this.moveTo(from)
    this.#asOneStep(() => {
      format(this.buffer, { start, end })
      return this.#textStart(start.line)
    })
  }

  /**
   * Puts what is covered in the register. When that is nothing, as for `dh` at the start of a
   * line or for `dd` on an empty text, the register stays as it is and this returns false.
   */
  #keep(name: OperatorName, covered: Covered): boolean {
    const text = this.buffer.textIn(covered)
    const isLine = covered.mode === "line" && (name === "yank" || this.buffer.text !== "")
    if (text === "" && !isLine) {
      return false
    }
    this.register.text = text
    this.register.mode = covered.mode
    return true
  }

  #copy(): void {
    const { clipboard, onClipboardError } = this.#options
    if (clipboard !== undefined) {
      clipboard.write(this.register.plainText).catch((error: unknown) => onClipboardError?.(error))
    }
  }

  /** Makes the edits of `edit` one undo step, which ends with the cursor where it returns. */
  #asOneStep(edit: () => Position | undefined): void {
    this.buffer.beginGroup()
    try {
      const position = edit()
      if (position !== undefined) {
        this.moveTo(position)
      }
    } finally {
      this.buffer.endGroup()
    }
  }

  /** The first character of `line` after its indent; of the last line when there is no such line. */
  #textStart(line: number): Position {
    const last = Math.min(line, this.buffer.lines.length - 1)
    return { line: last, column: indentOf(this.buffer.lines[last] ?? "") }
  }

  #follow({ to, goal }: MotionTarget): void {
    this.moveTo(to)
    if (goal !== undefined) {
      const { line, column } = this.buffer.cursor
      this.#goal = { cell: goal, line, column }
    }
  }

  #currentGoal(): number {
    const { cursor } = this.buffer
    const goal = this.#goal
    if (goal !== undefined && goal.line === cursor.line && goal.column === cursor.column) {
      return goal.cell
    }
    return cellAt(this.buffer.lines[cursor.line] ?? "", cursor.column)
  }
}
