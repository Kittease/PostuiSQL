// What vim 9.1 does with its macros. As in vim-objects.ts, every expected text was given by vim itself,
// patches 1 to 1752, and `node scripts/vim-cases.ts` asks the vim of the machine again. Keys without a
// character are the bytes that a terminal sends.

/**
 * Keys typed on a text whose cursor is at `|`, what some registers have before that, the text and the
 * cursor after the keys, what some registers have then, and what the case is about. A register is its
 * name and its text, and its name alone when it is empty. A key without a character is there as the
 * editor keeps it: its name between two `\u0080`, which `scripts/vim-cases.ts` translates. A space between keys only separates them, for
 * vim too, whose undo steps end there.
 */
export type MacroCase = readonly [
  keys: string,
  given: readonly string[],
  before: string,
  after: string,
  registers: readonly string[],
  why: string,
]

const esc = "\x1b"
const enter = "\r"
const backspace = "\x7f"
const ctrlR = "\x12"
const left = "\x1b[D"
const del = "\x1b[3~"

/** Keys recorded, and played. */
export const playCases: readonly MacroCase[] = [
  ["qaxq", [], "|abcdef", "|bcdef", ["ax"], "recording also does what is typed"],
  ["qaxq @a", [], "|abcdef", "|cdef", ["ax"], "played once"],
  ["qaxq 3@a", [], "|abcdefgh", "|efgh", ["ax"], "with a count"],
  ["qaxq @a @@", [], "|abcdefgh", "|defgh", ["ax"], "the last one again"],
  ["qaxq 2@a @@", [], "|abcdefgh", "|efgh", ["ax"], "again, without the count"],
  ["qaxq @a 2@@", [], "|abcdefgh", "|efgh", ["ax"], "again, with a count"],
  ["qa3xq @a", [], "|abcdefgh", "|gh", ["a3x"], "a count is recorded"],
  [
    `qaA,${esc}j0q 2@a`,
    [],
    "|one\ntwo\nthree\nfour",
    "one,\ntwo,\nthree,\n|four",
    [],
    "line by line",
  ],
  [
    `qaA,${esc}jq 9@a`,
    [],
    "|one\ntwo\nthree",
    "one,\ntwo,\nthree|,",
    [`aA,${esc}j`],
    "until a line is missing",
  ],
  [`qaixy${esc}q @a`, [], "|abc", "xx|yyabc", [`aixy${esc}`], "what is typed"],
  [
    `qaixy${backspace}z${enter}w${esc}q`,
    [],
    "|abc",
    "xz\n|wabc",
    [`aixy${backspace}z${enter}w${esc}`],
    "the keys that erase and break",
  ],
  [
    `qaixy${left}z${del}${esc}q @a`,
    [],
    "|abc",
    "xx|zzabc",
    [`aixy\u0080left\u0080z\u0080delete\u0080${esc}`],
    "and those without a character",
  ],
  [`qaié漢${esc}q @a`, [], "|x", "éé|漢漢x", [`aié漢${esc}`], "wide characters"],
  ["qa/two\rxq @a", [], "|a two b two", "a wo b |wo", ["a/two\rx"], "a search"],
  ["qaviwdq @a", [], "|one two three", "|two three", [], "a selection"],
  ["qaywPq 2@a", [], "|one two", "one |   one two", ["aywP"], "what is yanked and put"],
  ["vqalqd", [], "|abcdef", "|cdef", ["al"], "recorded during a selection"],
  ["v@ad", ["all"], "|abcdef", "|def", [], "played during a selection"],
]

/** The names, and what is added to a macro. */
export const nameCases: readonly MacroCase[] = [
  ["qaxq qAxq @a", [], "|abcdefghij", "|efghij", ["axx"], "a capital adds"],
  ["qAxq @a", [], "|abcdef", "|cdef", ["ax"], "to nothing too"],
  ["@A", ["ax"], "|abcdef", "|bcdef", ["ax"], "a capital plays the same one"],
  ["qaq", ["ax"], "|abcdef", "|abcdef", ["a"], "nothing typed empties it"],
  ["qAq", ["ax"], "|abcdef", "|abcdef", ["ax"], "or adds nothing"],
  ["q0xq", [], "|abcdef", "|bcdef", ["0x"], "a digit"],
  ['q"xq', [], "|abcdef", "|bcdef", ["0x"], "the unnamed one is 0"],
  ['"ayy qAjq p', [], "|ab\ncdef", "ab\ncdef\n|abj", ["aabj\n"], "a line stays a line"],
  ['yy @"', [], "|xj\nabc\ndef", "j\nabc\n|def", [], "the keys of a line that was yanked"],
  ['"ap 0 "bd$ @b', [`aihello${esc}`], "|", "hell|o", [`bihello${esc}`], "changed in the text"],
  ["qax3q", [], "|abcdef", "|bcdef", ["ax3"], "the count before q is recorded"],
  ["qadqq", [], "|abcdef", "|abcdef", ["adq"], "the q of dq only cancels"],
  ["@_", [], "|abcdef", "|abcdef", [], "the black hole has nothing to play"],
]

/** Macros that play others. */
export const nestedCases: readonly MacroCase[] = [
  ["qaxq qbl@aq @b", [], "|abcdefghij", "bd|fghij", ["ax", "bl@a"], "one plays another"],
  ["qb@aq @b", ["axx"], "|abcdefgh", "|efgh", ["b@a"], "recorded while it plays another"],
  ["@b @@", ["ax", "bl@al"], "|abcdefgh", "ac|efgh", [], "the last one is the inner one"],
  ["@b", ["ajx", "b@ax@ax"], "|a\na\na\na", "a\n\n|\na", [], "what comes after it goes on"],
  ["qaqqajx@aq @a", [], "|ab\nab\nab\nab\nab", "ab\nb\nb\nb\n|b", ["ajx@a"], "itself, to the end"],
  ["@a", ["axqx"], "|abcdefgh", "|cdefgh", ["axqx"], "a q that is played does nothing"],
]

/** Undo, and `.`. */
export const undoCases: readonly MacroCase[] = [
  ["qaxq 3@a u", [], "|abcdefgh", "|bcdefgh", [], "one undo takes the whole back, with its count"],
  ["qaxxq u", [], "|abcdefgh", "|bcdefgh", [], "what is recorded keeps its steps"],
  ["@b u", ["ax", "b@a@a"], "|abcdefgh", "|abcdefgh", [], "one that plays others too"],
  ["@a", ["axxuxx"], "|abcdef", "|cdef", [], "u undoes what the macro did"],
  ["x @a", ["axxuu"], "|abcdefgh", "|abcdefgh", [], "then what was done before it"],
  ["@a .", ["axx"], "|abcdefgh", "|defgh", [], "a dot repeats the last change, not the macro"],
  ["@a .", ["adwdw"], "|one two three four", "|four", [], "with its motion"],
  ["@a 2.", ["ax"], "|abcdefgh", "|defgh", [], "and with a count"],
  ["x @a", ["al."], "|abcdefgh", "b|defgh", [], "a dot in a macro"],
]

/** A command that cannot be done ends the macro: nothing after it is typed. */
export const stopCases: readonly MacroCase[] = [
  ["@a", ["ahx"], "|ab\ncd", "|ab\ncd", [], "h on the first column"],
  ["@a", ["alx"], "a|b\ncd", "a|b\ncd", [], "l on the last character"],
  ["3@a", ["axj"], "a|b\ncd", "a\n|d", [], "j on the last line ends the count too"],
  ["@a", ["akx"], "|ab\ncd", "|ab\ncd", [], "k on the first line"],
  ["@a", ["a3jx"], "|ab\ncd", "ab\n|d", [], "but not on the way to it"],
  ["@a", ["awx"], "a|b", "a|b", [], "w on the last character"],
  ["@a", ["awx"], "|ab", "|a", [], "but not on the last word"],
  ["@a", ["aex"], "a|b", "a|b", [], "e on the last character"],
  ["@a", ["abx"], "|ab", "|ab", [], "b at the start"],
  ["@a", ["afzx"], "|ab", "|ab", [], "f without its character"],
  ["@a", ["a/zz\rx"], "|ab", "|ab", [], "a search that finds nothing"],
  ["@a", ["adjx"], "|ab", "|ab", [], "an operator without its line"],
  ["@a", ["a2ddx"], "|ab", "|ab", [], "fewer lines than asked"],
  ["@a", ["a2$x"], "|ab", "|ab", [], "the end of a line that is not there"],
  ["@a", ["adi(x"], "|ab", "|ab", [], "an object that is not there"],
  [`@a ${esc}`, ["avi(x"], "|ab", "|ab", [], "or to select"],
  ["@a", ["a3rzx"], "|ab", "|ab", [], "too few characters to replace"],
  ["@a", ["a~x"], "|\nab", "|\nab", [], "nothing to turn"],
  ["@a", ["aJx"], "|ab", "|ab", [], "no line to join"],
  ["@a", ['a"bpx'], "|ab", "|ab", ["b"], "an empty register"],
  ["@a", ["a@bx"], "|ab", "|ab", ["b"], "a macro that is not there"],
  ["@a", [`a${ctrlR}x`], "|ab", "|ab", [], "nothing to redo"],
  ["@b", ["ahx", "bx@ax"], "|abcd", "|bcd", [], "a macro that stops ends the one that plays it"],
  ["@a", ["a0^$ggGx"], "|ab\ncd", "ab\n|d", [], "but not going where one is"],
  ["@a", ["adhx"], "|ab", "|b", [], "nor an operator on nothing"],
  ["@a", [`ax${esc}x`], "|abcd", "|cd", [], "nor Escape"],
  ["@a", [`ai${backspace}\u0080left\u0080x${esc}x`], "|ab", "|ab", [], "nor a key in insert mode"],
]

/** Every case. */
export const macroCases: readonly MacroCase[] = [
  ...playCases,
  ...nameCases,
  ...nestedCases,
  ...undoCases,
  ...stopCases,
]
