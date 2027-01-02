// Modal editing: turns key presses into motions and edits of a text buffer. Its keys are data, in
// `vimCommands`, so that the help can list them and the configuration can change them.
import type { Key } from "tui"
import type { Clipboard } from "../../core/index.ts"
import type { Statement } from "../../sql/statements.ts"
import type { Token } from "../../sql/tokenizer.ts"
import type { ActiveBinding, Mode } from "../keymap/keymap.ts"
import { chordOf, displayKeys, formatKeys, parseKeys } from "../keymap/keys.ts"
import type { Position, Range, SelectionMode, TextBuffer } from "./buffer.ts"
import { cellAt, clusterCount, clustersOf } from "./graphemes.ts"
import { completedKeys, Macros, Playing, Recording, textOfKey } from "./macros.ts"
import { earlierMark, isCapitalMark, isMark, jumpMark } from "./marks.ts"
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
  markLine,
  markPlace,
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
  joined,
  put,
  swapCase,
} from "./operators.ts"
import { backtick, isInEmptyPair, pairedTyping } from "./pairs.ts"
import {
  blackHole,
  clipboardRegister,
  fromPlainText,
  isRegister,
  nextRegister,
  plainTextOf,
  Registers,
  type RegisterText,
  registerName,
} from "./registers.ts"
import { type Change, extentOf, LastChange, selectExtent, TypedText } from "./repeat.ts"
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
  /** Set when the next key is the name of a mark, which the motion gets as `mark`. */
  toMark?: true
}

/** The command that is given the name of the register that the next one uses. */
export interface VimRegisterCommand extends VimCommandBase {
  kind: "register"
}

/** A command that is given the character typed after its keys: a line break for Enter. */
export interface VimCharacterCommand extends VimCommandBase {
  kind: "character"
  run: (vim: Vim, character: string, count: number | undefined) => void
  /** Called before the character is read. Returns whether the keys alone did something: `q`, twice. */
  runAlone?: (vim: Vim) => boolean
}

/**
 * Something the editor does when its keys are pressed: moves the cursor (`motion`), acts on the
 * text that the next motion covers (`operator`), tells an operator or the selection what to take
 * (`object`), uses the next character (`character`), names a register (`register`), or anything else
 * (`action`, which is given the count typed before it).
 */
export type VimCommand =
  | VimMotionCommand
  | VimCharacterCommand
  | VimRegisterCommand
  | (VimCommandBase & { kind: "object"; object: TextObject })
  | (VimCommandBase & { kind: "operator"; operator: OperatorName })
  | (VimCommandBase & { kind: "action"; run: (vim: Vim, count: number | undefined) => void })

/** What an editor uses besides its text. */
export interface VimOptions {
  /** Where yanked text is copied for other programs. */
  clipboard?: Pick<Clipboard, "write">
  /** Told when that copy fails. The register has the text all the same. */
  onClipboardError?: (error: unknown) => void
  /**
   * Gives the text of the clipboard, or throws an error that says what to do. Without it, `"+` has what
   * the editor copied last.
   */
  readClipboard?: () => string
  /** Give the same ones to several editors to yank in one and put in another. */
  register?: Registers
  /** Give the same one to several editors to change one and repeat that in another. */
  lastChange?: LastChange
  /** Give the same ones to several editors to go on recording a macro in another. */
  macros?: Macros
  /**
   * Finds the editor that has a capital mark, this one or another. When `show` is true, it is another
   * one, which takes the place of this one on the screen. Without it, a capital mark is as a small one.
   */
  withMark?: (name: string, show: boolean) => Vim | undefined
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

function toMark(id: string, description: string, keys: string, motion: Motion): VimCommand {
  const bindings = [{ keys, modes: moving }]
  return { kind: "motion", id: `editor.${id}`, description, bindings, motion, toMark: true }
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

/** Inserts at the cursor, as what is typed after an arrow in insert mode does. */
const insertHere = action("insert", "insert before the cursor", "i", ["normal"], (vim, count) =>
  vim.startInsert(vim.buffer.cursor, count),
)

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
  {
    kind: "character",
    id: "editor.mark",
    description: "mark this place with a letter",
    bindings: [{ keys: "m", modes: moving }],
    run: (vim, name) => vim.mark(name),
  },
  toMark("go-to-mark-line", "go to the line of a mark ('': go back)", "'", markLine),
  toMark("go-to-mark", "go to the exact place of a mark", "`", markPlace),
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
  action("toggle-case", "swap small and capital letters", "~", moving, (vim, count) =>
    vim.toggleCase(count),
  ),
  action("join-lines", "join the line with the next one", "J", moving, (vim, count) =>
    vim.joinLines(count),
  ),
  action("repeat", "repeat the last change", ".", ["normal"], (vim, count) => vim.repeat(count)),
  {
    kind: "register",
    id: "editor.register",
    description: "use the register a to z for the next key",
    bindings: [{ keys: '"', modes: moving }],
  },
  {
    kind: "character",
    id: "editor.insert-register",
    description: "put a register in the text",
    bindings: [{ keys: "ctrl+r", modes: ["insert"] }],
    run: (vim, name) => vim.insertRegister(name),
  },
  action("put-after", "paste after the cursor", "p", ["normal"], (vim, count) =>
    vim.put("after", count),
  ),
  action("put-before", "paste before the cursor", "P", ["normal"], (vim, count) =>
    vim.put("before", count),
  ),
  {
    kind: "character",
    id: "editor.record",
    description: "record a macro in a register, or end it",
    bindings: [{ keys: "q", modes: moving }],
    run: (vim, name) => vim.record(name),
    runAlone: (vim) => vim.endRecording(),
  },
  {
    kind: "character",
    id: "editor.play",
    description: "play the macro of a register (@: again)",
    bindings: [{ keys: "@", modes: moving }],
    run: (vim, name, count) => vim.play(name, count),
  },
  action("undo", "undo", "u", ["normal"], (vim, count) => vim.undo(count)),
  action("redo", "redo", "ctrl+r", ["normal"], (vim, count) => vim.redo(count)),
  insertHere,
  action("append", "insert after the cursor", "a", ["normal"], (vim, count) => {
    const { line, column } = vim.buffer.cursor
    vim.startInsert({ line, column: column + 1 }, count)
  }),
  action("insert-line-start", "insert at the start of the line", "I", ["normal"], (vim, count) => {
    const { line } = vim.buffer.cursor
    vim.startInsert({ line, column: indentOf(vim.buffer.lines[line] ?? "") }, count)
  }),
  action("append-line-end", "insert at the end of the line", "A", ["normal"], (vim, count) => {
    const { line } = vim.buffer.cursor
    vim.startInsert({ line, column: vim.buffer.lineLength(line) }, count)
  }),
  action("open-below", "insert on a new line below", "o", ["normal"], (vim, count) => {
    const { cursor } = vim.buffer
    const { line } = cursor
    vim.startInsert(cursor, count, "\n")
    vim.buffer.insert({ line, column: vim.buffer.lineLength(line) }, "\n", line + 1)
  }),
  action("open-above", "insert on a new line above", "O", ["normal"], (vim, count) => {
    const { cursor } = vim.buffer
    const { line } = cursor
    vim.startInsert(cursor, count, "\n")
    vim.buffer.insert({ line, column: 0 }, "\n", line)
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
  action("delete-after", "delete the character after", "delete", ["insert"], (vim) =>
    vim.deleteAfter(),
  ),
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

/** A register for the command being typed, with the count before it and how all that was typed. */
interface ChosenRegister {
  name: string
  count: number | undefined
  typed: string
}

/** What is said about a name that no register has. */
const noRegister = 'There is no such register. Its name is a letter, a digit, or one of " - _ + *.'

/** What is said about a name that no mark has. */
const noMark = "A mark is a letter: a to z for this buffer, or A to Z for one of any buffer."

/** How long the keys of a macro are played before the screen is drawn again, in milliseconds. */
const turnTime = 12

/** A macro of fewer keys is played at once, even on a slow machine, unless it takes `longTurn`. */
const turnKeys = 50

/** How long a turn can be when its keys are slow, as on a very long text, in milliseconds. */
const longTurn = 250

/**
 * Whether a motion leads far, as a search does: as in vim, what is deleted up to there goes to `"1`,
 * even a part of a line.
 */
function isFar(command: VimCommand): boolean {
  return (
    command.kind === "motion" &&
    (command.search !== undefined ||
      command.id === "editor.go-to-mark" ||
      command.id === "editor.block-backward" ||
      command.id === "editor.block-forward")
  )
}

/** Whether `''` goes back to where the cursor was before a command, as in vim. */
function isJump(command: VimCommand): boolean {
  return (
    isFar(command) ||
    command.id === "editor.go-to-mark-line" ||
    command.id === "editor.top" ||
    command.id === "editor.bottom"
  )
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
  /** What was yanked and deleted. Its text is what `p` and `P` put when no register is named. */
  readonly register: Registers
  #options: VimOptions
  #commands: ReadonlyMap<string, VimCommand>
  #defaults: readonly Entry[]
  #mode: VimMode = "normal"
  #register: ChosenRegister | undefined
  #operator: PendingOperator | undefined
  #count: number | undefined
  #chords: readonly string[] = []
  #keys: readonly Key[] = []
  /** The command whose keys are typed but that still needs a character or a pattern. */
  #reading: VimMotionCommand | VimCharacterCommand | VimRegisterCommand | undefined
  #prompt: string | undefined
  #find: CharacterFind | undefined
  #pattern: string | undefined
  #matchesShown = false
  #message: string | undefined
  /** The goal of vertical motions, and where the cursor must still be for it to hold. */
  #goal: { readonly cell: number; readonly line: number; readonly column: number } | undefined
  #lastChange: LastChange
  /** The command that runs, which becomes the last change once it changes something. */
  #running: Change | undefined
  /** Where the cursor was when a change of a selection is repeated: in lines, it keeps its column. */
  #repeatedFrom: Position | undefined
  /** What was typed since insert mode was entered, or since the cursor last moved in it. */
  #typed = new TypedText()
  /** How many times it is there once insert mode is left, each after the first one on `#opening`. */
  #copies = 1
  #opening = ""
  /** Whether the cursor moved after what was typed, so that what comes next is another change. */
  #movedAway = false
  #macros: Macros
  /** What is left of the macro that is played. Its changes are one undo step. */
  #playing: Playing | undefined
  /** The keys in force in each mode, which cannot change while a macro is played. */
  #playedEntries: Map<VimMode, readonly Entry[]> | undefined
  /** Whether the last command could not be done, which stops a macro. */
  #failed = false

  constructor(
    buffer: TextBuffer,
    commands: readonly VimCommand[] = [...vimCommands, ...objectCommands],
    options: VimOptions = {},
  ) {
    this.buffer = buffer
    this.register = options.register ?? new Registers()
    this.#lastChange = options.lastChange ?? new LastChange()
    this.#macros = options.macros ?? new Macros()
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

  /** The counts and keys typed so far, such as `5g`, `"ad` or `2d3`, or an empty string. */
  get pending(): string {
    const operator = this.#operator
    const start =
      operator === undefined ? "" : `${operator.count ?? ""}${formatKeys(operator.chords)}`
    return `${this.#register?.typed ?? ""}${start}${this.#count ?? ""}${formatKeys(this.#chords)}`
  }

  /**
   * The matches to highlight in a line: those of the pattern being typed, or else of the last
   * search. Escape in normal mode hides them until the next search.
   */
  matchesIn(line: number): readonly Range[] {
    const pattern = this.#prompt || (this.#matchesShown ? this.#pattern : undefined)
    return pattern === undefined ? [] : matchesInLine(this.buffer, line, pattern)
  }

  /** The name of the register that a macro is recorded in, or undefined when none is. */
  get recording(): string | undefined {
    return this.#macros.recording?.name
  }

  /** The name of the register that is played, or undefined when none is: `playTurn` then goes on. */
  get playing(): string | undefined {
    return this.#playing?.name
  }

  /**
   * Takes a key. One that starts a long macro only plays the start of it: call `playTurn` until
   * `playing` is undefined. What is typed meanwhile does nothing.
   */
  handle(key: Key): VimResult {
    if (this.playing !== undefined) {
      return { type: "handled" }
    }
    const { recording } = this.#macros
    recording?.before(this.#mode, this.#keys.length === 0)
    const result = this.#take(key)
    if (recording !== undefined) {
      const isComplete = this.#keys.length === 0
      if (result.type !== "unhandled") {
        recording.add(textOfKey(key), this.#mode, isComplete)
      } else if (isComplete) {
        recording.drop()
      }
    }
    if (this.playing !== undefined) {
      this.playTurn()
    }
    return result
  }

  /** Starts to record the keys in a register. */
  record(name: string): void {
    if (/^[a-z0-9"]$/i.test(name)) {
      this.#macros.recording = new Recording(name, this.#mode)
    } else {
      this.#message = "A macro is recorded in a register from a to z, or from 0 to 9. :q quits."
    }
  }

  /** Puts what was recorded in its register. Returns false when there is nothing to end. */
  endRecording(): boolean {
    if (this.#playing !== undefined) {
      // As in vim, a macro neither starts nor ends a recording.
      return true
    }
    const { recording } = this.#macros
    if (recording === undefined) {
      return false
    }
    this.register.record(recording.name, recording.text)
    this.#macros.recording = undefined
    return true
  }

  /** Plays the keys of a register, or of the last one played for `@`. A macro can play another. */
  play(name: string, count = 1): void {
    const wanted = name === "@" ? this.#macros.last : name
    if (wanted === undefined || !isRegister(wanted)) {
      this.#message = wanted === undefined ? "No macro was played yet." : noRegister
      this.#fail()
      return
    }
    this.#macros.last = wanted
    const taken = this.#read(wanted)
    if (taken === undefined) {
      return
    }
    const playing = this.#playing ?? this.#startPlaying(new Playing(wanted))
    playing.start(plainTextOf(taken), count)
  }

  #startPlaying(playing: Playing): Playing {
    this.#playing = playing
    this.#playedEntries = new Map()
    this.buffer.beginGroup()
    return playing
  }

  /** Puts a mark at the cursor. A capital letter is taken from the editor that had it. */
  mark(name: string): void {
    if (!isMark(name)) {
      this.#message = noMark
      this.#fail()
      return
    }
    if (isCapitalMark(name)) {
      this.#options.withMark?.(name, false)?.buffer.setMark(name, undefined)
    }
    this.buffer.setMark(name === earlierMark ? jumpMark : name, this.buffer.cursor)
  }

  /**
   * Goes to the capital mark of another editor, which takes the place of this one. As in vim, the macro
   * that is played goes on there. Returns false when no other one has it.
   */
  #leaveFor(command: VimMotionCommand, name: string): boolean {
    const playing = this.#playing
    const other = isCapitalMark(name) ? this.#options.withMark?.(name, true) : undefined
    if (other === undefined || other === this) {
      return false
    }
    this.settle()
    this.#message = undefined
    other.#arrive(command, name, playing)
    return true
  }

  #arrive(command: VimMotionCommand, name: string, playing: Playing | undefined): void {
    this.#message = undefined
    if (playing !== undefined) {
      this.#startPlaying(playing)
    }
    this.#complete(command, name)
  }

  /**
   * Does what makes `''` go back to where the cursor is now. As in vim, that is only when the cursor
   * then is elsewhere, and when that place is still there.
   */
  #jump(run: () => void): void {
    const { buffer } = this
    buffer.renameMark(jumpMark, earlierMark)
    buffer.setMark(jumpMark, buffer.cursor)
    this.#failed = false
    run()
    const from = buffer.mark(jumpMark)
    const { line, column } = buffer.cursor
    const isElsewhere = from !== undefined && (from.line !== line || from.column !== column)
    if (!isElsewhere && (this.#failed || buffer.mark(earlierMark) !== undefined)) {
      buffer.renameMark(earlierMark, jumpMark)
    } else {
      buffer.setMark(earlierMark, undefined)
    }
  }

  /** Plays the next keys of a macro, for a few milliseconds. `playing` tells whether some are left. */
  playTurn(): void {
    const since = performance.now()
    let played = 0
    while (this.#playNext()) {
      played++
      const time = performance.now() - since
      if (time >= longTurn || (time >= turnTime && played >= turnKeys)) {
        return
      }
    }
  }

  /** Plays a key. Returns false once the macro has ended, or when that key could not do its work. */
  #playNext(): boolean {
    const playing = this.#playing
    if (playing === undefined) {
      return false
    }
    // As in vim, the line breaks of lines that were yanked go down a line, or are typed.
    const isMoving = this.#mode !== "insert" && this.#reading === undefined
    const key = playing.next(isMoving ? "down" : "enter")
    this.#failed = false
    if (key !== undefined) {
      const result = this.#take(key)
      // As in vim, Escape is never too much.
      if (result.type === "unhandled" && chordOf(key) !== "escape") {
        const name = displayKeys([chordOf(key) ?? key.name])
        this.#message = `The macro stopped at the key "${name}": it can only use those of the editor.`
        this.#failed = true
      }
    }
    if (playing.isTooLong) {
      this.#message = "The macro stopped after 100,000 times."
      this.#failed = true
    }
    if (key !== undefined && !this.#failed) {
      return true
    }
    this.#endPlaying()
    return false
  }

  #endPlaying(): void {
    if (this.#playing !== undefined) {
      this.#playing = undefined
      this.#playedEntries = undefined
      this.buffer.endGroup()
    }
  }

  /** The command could not be done. As in vim, nothing that is typed in insert mode fails. */
  #fail(): void {
    if (this.#mode !== "insert") {
      this.#failed = true
    }
  }

  /** Takes a key, typed or played. */
  #take(key: Key): VimResult {
    if (this.#mode === "insert" && key.name === "paste") {
      this.reset()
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
      return this.#prompt === undefined || reading.kind !== "motion"
        ? this.#readCharacter(reading, chord, key)
        : this.#readPattern(reading, this.#prompt, chord, key)
    }
    if (this.#mode !== "insert" && this.#countDigit(chord)) {
      this.#keys = [...this.#keys, key]
      return { type: "pending" }
    }
    return this.#handleChord(chord, key)
  }

  /** Drops the pending register, operator, count and keys, and the search pattern being typed. */
  reset(): void {
    this.#register = undefined
    this.#operator = undefined
    this.#reading = undefined
    this.#prompt = undefined
    this.#count = undefined
    this.#chords = []
    this.#keys = []
  }

  /**
   * Goes back to normal mode with nothing pending, as when the focus goes elsewhere. A macro that is
   * played stops there.
   */
  settle(): void {
    this.reset()
    this.leaveInsert()
    this.leaveVisual()
    this.#endPlaying()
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
    this.#leaveTyped()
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
   *
   * @param copies how many times what is typed is there once insert mode is left.
   * @param opening what comes before each of them but the first: a line break to have lines.
   */
  startInsert(position: Position = this.buffer.cursor, copies = 1, opening = ""): void {
    this.#remember()
    this.#typed = this.#running?.typed ?? new TypedText()
    this.#copies = copies
    this.#opening = opening
    this.#movedAway = false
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
    if (this.#copies > 1) {
      this.#typed.repeat(this.buffer, this.#copies - 1, this.#opening)
    }
    this.#mode = "normal"
    const { line, column } = this.buffer.cursor
    this.moveTo({ line, column: column - 1 })
    this.buffer.endGroup()
  }

  /** Types a text at the cursor, in insert mode. */
  insertText(text: string): void {
    this.#typing().type(text)
    this.buffer.insert(this.buffer.cursor, text)
  }

  /** Puts a suggestion in place of `range`, which is around the cursor, in insert mode. */
  complete({ start, end }: Range, text: string): void {
    const { buffer } = this
    const { cursor } = buffer
    const before = buffer.textIn({ start, end: cursor })
    const after = buffer.textIn({ start: cursor, end })
    this.#typing().complete(before, after, text)
    // A macro is played without the list: it has the keys that do the same.
    this.#macros.recording?.add(completedKeys(before, after, text), this.#mode, true)
    buffer.replace({ start, end }, text)
  }

  /**
   * Where what is typed is kept for `.`. As in vim, what is typed after the cursor has moved is a
   * change of its own, as if `i` was typed there.
   */
  #typing(): TypedText {
    if (this.#movedAway) {
      this.#movedAway = false
      this.#typed = new TypedText()
      this.#lastChange.change = {
        command: insertHere,
        operator: undefined,
        register: undefined,
        count: undefined,
        character: undefined,
        find: undefined,
        pattern: undefined,
        extent: undefined,
        typed: this.#typed,
      }
    }
    return this.#typed
  }

  /** The cursor moves in insert mode: as in vim, what was typed before is there only once. */
  #leaveTyped(): void {
    this.#movedAway = true
    this.#copies = 1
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
      this.#typing().type(character, typing.closing)
      this.buffer.insert(cursor, character + typing.closing)
    } else {
      this.#typing().pass(character)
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
    const { cursor } = buffer
    const isPair =
      cursor.column > 0 && isInEmptyPair(buffer, (opening) => this.#pairTokens(opening))
    const end = isPair ? buffer.after(cursor) : cursor
    if (buffer.delete({ start: buffer.before(cursor), end }) === "") {
      return
    }
    this.#typing().eraseBefore()
    if (isPair) {
      this.#typing().eraseAfter()
    }
  }

  /** Deletes the character after the cursor, or the line break. */
  deleteAfter(): void {
    const { cursor } = this.buffer
    this.buffer.delete({ start: cursor, end: this.buffer.after(cursor) })
    // As in vim, also when there was nothing to delete here.
    this.#typing().eraseAfter()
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
      const covered = this.#takeSelection()
      if (covered !== undefined && character !== "\n") {
        const lines = buffer.textIn(covered).split("\n")
        const text = lines.map((line) => character.repeat(clusterCount(line))).join("\n")
        this.#rewrite(covered, text, covered.start)
      }
      return
    }
    const { line, column } = buffer.cursor
    const last = column + count
    if (last > buffer.lineLength(line)) {
      this.#fail()
      return
    }
    const isBreak = character === "\n"
    this.#remember()
    this.#asOneStep(() => {
      const range = { start: { line, column }, end: { line, column: last } }
      buffer.replace(range, isBreak ? character : character.repeat(count))
      return isBreak ? { line: line + 1, column: 0 } : { line, column: last - 1 }
    })
  }

  /**
   * Swaps the small and the capital letters of the selection, or of `count` characters from the
   * cursor, which goes past them. They are all in its line.
   */
  toggleCase(count = 1): void {
    const { buffer } = this
    if (this.#mode === "visual") {
      const covered = this.#takeSelection()
      if (covered !== undefined) {
        this.#rewrite(covered, swapCase(buffer.textIn(covered)), covered.from)
      }
      return
    }
    const { line, column } = buffer.cursor
    const end = buffer.clamp({ line, column: column + count })
    if (end.column > column) {
      const covered: Covered = {
        mode: "character",
        start: { line, column },
        end,
        from: { line, column },
      }
      this.#rewrite(covered, swapCase(buffer.textIn(covered)), end)
    } else {
      this.#fail()
    }
  }

  /**
   * Makes one line of those of the selection, or of `count` lines from the cursor: of two at least.
   * The cursor goes to where the last one was added. A count that is too big takes the lines there are.
   */
  joinLines(count = 2): void {
    const { buffer } = this
    const { cursor, anchor } = buffer
    const selected = this.#takeSelection()
    const first = Math.min(cursor.line, anchor?.line ?? cursor.line)
    const wanted = anchor === undefined ? count : Math.abs(anchor.line - cursor.line) + 1
    const last = Math.min(first + Math.max(2, wanted) - 1, buffer.lines.length - 1)
    if (this.#running !== undefined && count > 2) {
      // As in vim, the count to repeat is that of the lines there were.
      this.#running.count = Math.min(count, last - first + 1)
    }
    if (last > first) {
      const covered = coveredLines(buffer, first, last, { line: first, column: cursor.column })
      const { text, column, columnOf } = joined(buffer.lines.slice(first, last + 1))
      const { marks } = buffer
      this.#rewrite(covered, text, { line: first, column })
      for (const { name, line, column: before } of marks) {
        if (line > first && line <= last) {
          buffer.setMark(name, { line: first, column: columnOf(line - first, before) })
        }
      }
      return
    }
    if (count === 2 || selected !== undefined) {
      this.#fail()
    }
    if (selected !== undefined || count > 2) {
      // As in vim, without a line below, it changes nothing but is the last change all the same.
      this.#remember()
      this.moveTo(selected?.from ?? { line: first, column: 0 })
    }
  }

  /** Puts another text in place of what is covered, as one undo step, then goes to `position`. */
  #rewrite({ start, end, from }: Covered, text: string, position: Position): void {
    this.#remember()
    this.moveTo(from)
    this.#asOneStep(() => {
      this.buffer.replace({ start, end }, text)
      return position
    })
  }

  /**
   * Does the last change again from the cursor, with `count` in place of its own count. A change of
   * a selection takes as much text, whatever the count. It is one undo step.
   *
   * As in vim, it uses the register of the change, or the next one from `"1` to `"9`, so that `"1p`
   * then `.` puts older and older deletions. One that is named before `.` is for a change without one.
   */
  repeat(count: number | undefined): void {
    const last = this.#lastChange.change
    const named = this.#running?.register
    if (last === undefined) {
      this.#message = "There is no change to repeat yet."
      this.#fail()
      return
    }
    if (last.extent !== undefined) {
      this.#repeatedFrom = this.buffer.cursor
      this.#mode = "visual"
      selectExtent(this.buffer, last.extent)
    }
    this.#find = last.find ?? this.#find
    this.#pattern = last.pattern ?? this.#pattern
    this.#perform({
      command: last.command,
      operator: last.operator,
      register: last.register === undefined ? named : nextRegister(last.register),
      count: count ?? last.count,
      character: last.character,
      find: last.find,
      pattern: last.pattern,
      extent: last.extent,
      typed: last.typed,
    })
    this.#repeatedFrom = undefined
    if (this.mode === "insert") {
      last.typed.repeat(this.buffer, 1, "")
      this.leaveInsert()
    }
  }

  /** Makes the command that runs the last change. To call before it changes the text. */
  #remember(): void {
    if (this.#running !== undefined) {
      this.#lastChange.change = this.#running
    }
  }

  /** Puts the register that was named, or the last one used, `count` times after or before the cursor. */
  put(side: "after" | "before", count = 1): void {
    this.#remember()
    const taken = this.#read(this.#running?.register)
    if (taken !== undefined) {
      this.#asOneStep(() => put(this.buffer, taken, side, count))
    }
  }

  /** Types what a register holds at the cursor, in insert mode. */
  insertRegister(name: string): void {
    if (!isRegister(name)) {
      this.#message = noRegister
      return
    }
    const taken = this.#read(name)
    if (taken !== undefined) {
      this.insertText(plainTextOf(taken))
    }
  }

  /** What a register holds now, or undefined when it is empty. Only says why it cannot be read. */
  registerText(name: string): RegisterText | undefined {
    return registerName(name) === clipboardRegister
      ? this.#readClipboard()
      : this.register.get(name)
  }

  /** What a register holds. Says so when one that was named is empty. */
  #read(name: string | undefined): RegisterText | undefined {
    const taken = name === undefined ? this.register.get(name) : this.registerText(name)
    if (taken === undefined && name !== undefined) {
      this.#message ??= `The register "${name} is empty.`
    }
    if (taken === undefined && name !== blackHole) {
      this.#fail()
    }
    return taken
  }

  #readClipboard(): RegisterText | undefined {
    const copied = this.register.get(clipboardRegister)
    const { readClipboard } = this.#options
    if (readClipboard === undefined) {
      return copied
    }
    let text: string
    try {
      text = readClipboard().replace(/\r\n?/g, "\n")
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      this.#message = `The clipboard was not read. ${reason}`
      return undefined
    }
    if (copied !== undefined && plainTextOf(copied) === text) {
      return copied
    }
    return text === "" ? undefined : fromPlainText(text)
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
    this.#jump(() => this.#reverse(count, () => this.buffer.undo()))
  }

  /** Applies the last `count` undone steps again, as far as there are. */
  redo(count = 1): void {
    this.#jump(() => this.#reverse(count, () => this.buffer.redo()))
  }

  #reverse(count: number, step: () => boolean): void {
    let done = 0
    while (done < count && step()) {
      done++
    }
    if (done < count) {
      this.#fail()
    }
    this.moveTo(this.buffer.cursor)
    if (this.#playing !== undefined) {
      // It ended the step of the macro. What the macro still changes is another one.
      this.buffer.beginGroup()
    }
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
    const played = this.#playedEntries?.get(mode)
    if (played !== undefined) {
      return played
    }
    const bindings = this.#options.bindings?.(mode)
    const all =
      bindings === undefined
        ? this.#defaults
        : bindings.flatMap(({ action, chords, modes }) => {
            const command = this.#commands.get(action)
            return command === undefined
              ? []
              : [{ chords, modes: modes.filter(isVimMode), command }]
          })
    const entries = all.filter(({ modes }) => modes.includes(mode))
    this.#playedEntries?.set(mode, entries)
    return entries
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
      if (command.kind === "character" && command.runAlone?.(this) === true) {
        this.reset()
        return { type: "handled" }
      }
      if (
        command.kind === "character" ||
        command.kind === "register" ||
        (command.kind === "motion" && (command.find || command.toMark || command.search === "new"))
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
    const isNamed = this.#register !== undefined
    this.reset()
    if (operator !== undefined || isObject || isNamed) {
      // As in vim, the key only cancels the operator: the `q` of `dq` must not quit the app. Nor must
      // that of `viq`, where the selection stays, or of `"az`.
      this.#fail()
      return { type: "handled" }
    }
    const text = this.#mode === "insert" ? typedText(key) : undefined
    if (text !== undefined) {
      this.#type(text)
      return { type: "handled" }
    }
    return { type: "unhandled", keys }
  }

  /** Takes the key after `f`, `F`, `t`, `T`, `r`, `m`, `"`, and the like, or `Ctrl+r` in insert mode. */
  #readCharacter(
    command: VimMotionCommand | VimCharacterCommand | VimRegisterCommand,
    chord: string,
    key: Key,
  ): VimResult {
    const character = chord === "tab" ? "\t" : typedText(key)
    if (command.kind === "register" && character !== undefined) {
      return this.#chooseRegister(character, key)
    }
    if (command.kind === "character" && (character !== undefined || chord === "enter")) {
      return this.#complete(command, character ?? "\n")
    }
    if (command.kind === "motion" && command.toMark && character !== undefined) {
      return this.#complete(command, character)
    }
    if (character === undefined || command.kind !== "motion" || command.find === undefined) {
      const keys = [...this.#keys, key]
      // Enter only cancels too: given back, it would run the statement.
      const isUsed =
        this.#operator !== undefined ||
        this.#register !== undefined ||
        command.kind === "register" ||
        chord === "enter"
      this.reset()
      this.#fail()
      return isUsed ? { type: "handled" } : { type: "unhandled", keys }
    }
    const { backward, till } = command.find
    this.#find = { character, backward, till }
    return this.#complete(command)
  }

  /** Takes the name of the register for the next command. A name that is typed again replaces it. */
  #chooseRegister(name: string, key: Key): VimResult {
    if (!isRegister(name)) {
      this.reset()
      this.#message = noRegister
      this.#fail()
      return { type: "handled" }
    }
    const before = this.#register
    this.#register = {
      name,
      count: multiplied(before?.count, this.#count),
      typed: `${before?.typed ?? ""}${this.#count ?? ""}${formatKeys(this.#chords)}${name}`,
    }
    this.#reading = undefined
    this.#count = undefined
    this.#chords = []
    this.#keys = [...this.#keys, key]
    return { type: "pending" }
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
  #complete(command: VimCommand, character?: string): VimResult {
    const operator = this.#operator
    const register = this.#register
    const count = multiplied(multiplied(register?.count, operator?.count), this.#count)
    this.reset()
    const { kind } = command
    const isSelection = this.#mode === "visual" && kind !== "motion" && kind !== "object"
    this.#perform({
      command,
      operator: operator?.name,
      register: register?.name,
      count,
      character,
      find: kind === "motion" && command.find !== undefined ? this.#find : undefined,
      pattern: kind === "motion" && command.search === "new" ? this.#pattern : undefined,
      extent: isSelection
        ? extentOf(this.buffer, this.#currentGoal() === Number.POSITIVE_INFINITY)
        : undefined,
      typed: new TypedText(),
    })
    return { type: "handled" }
  }

  /** Runs a command, typed or repeated. Those that change the text call `#remember`. */
  #perform(change: Change): void {
    if (isJump(change.command)) {
      this.#jump(() => this.#performHere(change))
    } else {
      this.#performHere(change)
    }
  }

  #performHere(change: Change): void {
    const { command, operator, count, character } = change
    this.#running = change
    if (operator === undefined) {
      this.#run(command, count, character)
    } else {
      this.#runOperator(operator, command, count)
    }
    this.#running = undefined
  }

  #run(command: VimCommand, count: number | undefined, character: string | undefined): void {
    if (command.kind === "action") {
      command.run(this, count)
      return
    }
    if (command.kind === "operator") {
      this.#operateOnSelection(command.operator)
      return
    }
    if (command.kind === "character") {
      if (character !== undefined) {
        command.run(this, character, count)
      }
      return
    }
    if (command.kind === "object") {
      this.#select(this.#objectOf(command.object, count))
      return
    }
    if (command.kind === "register") {
      return
    }
    const target = this.#targetOf(command, count)
    if (target === undefined && command.toMark && this.#leaveFor(command, character ?? "")) {
      return
    }
    if (target === undefined || target.fails === true) {
      this.#fail()
    }
    if (target !== undefined) {
      this.#go(target)
    }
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
    } else {
      this.#fail()
    }
  }

  /** Goes to a target in any mode. */
  #go(target: MotionTarget): void {
    if (this.#mode !== "insert") {
      this.#follow(target)
      return
    }
    // As in vim, what is typed after the cursor has moved is another undo step.
    this.#leaveTyped()
    this.buffer.endGroup()
    this.#follow(target)
    this.buffer.beginGroup()
  }

  /** Where a motion leads. A search also sets the matches to show, and a mark or a search the message. */
  #targetOf(
    command: VimMotionCommand,
    count: number | undefined,
    operator?: OperatorName,
  ): MotionTarget | undefined {
    const mark = this.#running?.character
    const target = command.motion(this.buffer, {
      count,
      goal: this.#currentGoal(),
      find: this.#find,
      pattern: this.#pattern,
      mark,
      operator,
    })
    if (command.toMark && target === undefined) {
      this.#message = this.#withoutPlace(mark ?? "", operator !== undefined)
    }
    if (command.search !== undefined) {
      this.#matchesShown = target !== undefined
      this.#message = target === undefined ? this.#notFound() : undefined
    }
    return target
  }

  /** Why there is no mark to go to. An operator only looks for one in this buffer. */
  #withoutPlace(mark: string, isHere: boolean): string {
    if (!isMark(mark)) {
      return noMark
    }
    return this.buffer.mark(mark) === undefined
      ? `The mark "${mark}" is not set${isHere ? " in this buffer" : ""}.`
      : `The line of the mark "${mark}" is gone.`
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
  #runOperator(name: OperatorName, command: VimCommand, count: number | undefined): void {
    if (command.kind === "motion") {
      this.#operateOnMotion(name, this.#targetOf(command, count, name))
      return
    }
    if (command.kind === "object") {
      const target = this.#objectOf(command.object, count)
      if (target !== undefined) {
        const { start, to, span } = target
        this.#operateOnMotion(name, { to, span }, start)
      } else {
        this.#fail()
      }
      return
    }
    const { cursor } = this.buffer
    const last = this.buffer.lines.length - 1
    const wanted = cursor.line + (count ?? 1) - 1
    // As in vim, `2dd` takes the lines there are, except on the last one, where it does nothing.
    if (cursor.line < last || wanted === last) {
      const covered = coveredLines(this.buffer, cursor.line, Math.min(wanted, last), cursor)
      this.#operate(name, name === "format" ? this.#widened(covered) : covered)
    } else {
      this.#fail()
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
    } else {
      this.#fail()
    }
  }

  #operateOnSelection(name: OperatorName): void {
    if (name === "format") {
      this.buffer.select("line")
    }
    const covered = this.#takeSelection()
    if (covered !== undefined) {
      this.#operate(name, covered)
    }
  }

  /** Leaves visual mode and gives what was selected, for a command to act on. */
  #takeSelection(): Covered | undefined {
    const covered = coveredBySelection(this.buffer)
    this.leaveVisual()
    const from = this.#repeatedFrom
    if (covered === undefined || covered.mode === "character" || from === undefined) {
      return covered
    }
    const { mode, start, end } = covered
    return { mode, start, end, from }
  }

  #operate(name: OperatorName, covered: Covered): void {
    if (name === "format") {
      this.#format(covered)
      return
    }
    if (name !== "yank") {
      this.#remember()
    }
    this.moveTo(covered.from)
    this.#keep(name, covered)
    if (name === "change") {
      this.startInsert()
      // Of whole lines, the first one is emptied and the others are removed.
      this.buffer.delete(covered, covered.mode === "line" ? covered.start.line + 1 : undefined)
    } else if (name === "delete") {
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
    this.#remember()
    this.moveTo(from)
    this.#asOneStep(() => {
      format(this.buffer, { start, end })
      return this.#textStart(start.line)
    })
  }

  /**
   * Puts what is covered in the registers. When that is nothing, as for `dh` at the start of a
   * line or for `dd` on an empty text, they stay as they are. What is yanked without a name is also
   * copied for other programs.
   */
  #keep(name: OperatorName, { mode, start, end }: Covered): void {
    const text = this.buffer.textIn({ start, end })
    const isLine = mode === "line" && (name === "yank" || this.buffer.text !== "")
    const register = this.#running?.register
    if ((text === "" && !isLine) || register === blackHole) {
      return
    }
    const taken: RegisterText = { text, mode }
    const command = this.#running?.command
    if (name === "yank") {
      this.register.yank(register, taken)
    } else {
      this.register.delete(register, taken, command !== undefined && isFar(command))
    }
    const isUnnamed = register === undefined || register === '"'
    if (isUnnamed ? name === "yank" : registerName(register) === clipboardRegister) {
      this.#copy(taken)
    }
  }

  #copy(taken: RegisterText): void {
    this.register.copied(taken)
    const { clipboard, onClipboardError } = this.#options
    if (clipboard !== undefined) {
      clipboard.write(plainTextOf(taken)).catch((error: unknown) => onClipboardError?.(error))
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
