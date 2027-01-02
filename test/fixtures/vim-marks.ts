// What vim 9.1 does with its marks. As in vim-objects.ts, every expected text was given by vim itself,
// patches 1 to 1752, and `node scripts/vim-cases.ts` asks the vim of the machine again. Keys without a
// character are the bytes that a terminal sends.

/**
 * Keys typed on a text whose cursor is at `|`, the text and the cursor after them, the marks then, and
 * what the case is about. A mark is its name, its line and its column, from 1: those of `a`, `b`, `A`
 * and `'` that are set. A space between keys only separates them, for vim too, whose undo steps end there.
 */
export type MarkCase = readonly [
  keys: string,
  before: string,
  after: string,
  marks: string,
  why: string,
]

/**
 * Keys typed in a first buffer, `a1` to `a5` with the cursor on the 2 of `a2`, then in a second one, `b1`
 * to `b5` with the cursor on the 4 of `b4`. Some registers have a macro before that. `after` has the
 * texts of both, with `|` in the one that is on the screen.
 */
export type BuffersCase = readonly [
  first: string,
  second: string,
  given: readonly string[],
  after: readonly [string, string],
  why: string,
]

const esc = "\x1b"
const enter = "\r"
const ctrlR = "\x12"
const backspace = "\x7f"

/** Setting a mark and going to it. */
export const jumpCases: readonly MarkCase[] = [
  ["ma", "a|b\ncd", "a|b\ncd", "a1:2 '1:1", "the cursor stays"],
  ["majj'a", "  a|b\ncd\nef", "  |ab\ncd\nef", "a1:4 '3:2", "the first character of its line"],
  ["majj`a", "  a|b\ncd\nef", "  a|b\ncd\nef", "a1:4 '3:2", "its exact place"],
  ["majma`a", "a|b\ncd", "ab\nc|d", "a2:2 '1:1", "set again elsewhere"],
  ["majmb'a`b", "a|b\ncd", "ab\nc|d", "a1:2 b2:2 '1:1", "two marks"],
  ["mAjj'A", "a|b\ncd\nef", "|ab\ncd\nef", "A1:2 '3:2", "a capital in its own buffer"],
  ["3majj2`a", "a|b\ncd\nef", "a|b\ncd\nef", "a1:2 '3:2", "a count changes nothing"],
  ["'b", "a|b\ncd", "a|b\ncd", "'1:1", "a mark that is not set"],
  ["`b", "a|b\ncd", "a|b\ncd", "'1:1", "nor its place"],
  ["ma`a", "a|b\ncd", "a|b\ncd", "a1:2 '1:1", "going where one is is no jump"],
  ["madaw`a", "one t|wo", "on|e", "a1:6 '1:1", "past the end of its line"],
]

/** The place before the last jump. */
export const backCases: readonly MarkCase[] = [
  ["G''", "ab\n  c|d\nef\ngh", "ab\n  |cd\nef\ngh", "'4:1", "its line"],
  ["G``", "ab\n  c|d\nef\ngh", "ab\n  c|d\nef\ngh", "'4:1", "its exact place"],
  ["G````", "ab\nc|d\nef\ngh", "ab\ncd\nef\n|gh", "'2:2", "and back again"],
  ["''", "ab\nc|d", "|ab\ncd", "'2:2", "the start of the text before any jump"],
  ["jj``", "ab\nc|d\nef\ngh", "|ab\ncd\nef\ngh", "'4:2", "j is no jump"],
  ["gg", "ab\ncd\ne|f", "|ab\ncd\nef", "'3:2", "gg is one"],
  ["2G", "ab\ncd\ne|f", "ab\n|cd\nef", "'3:2", "and a line number"],
  [`/f${enter}`, "ab\nc|d\nef", "ab\ncd\ne|f", "'2:2", "and a search"],
  [`/c${enter}n`, "a|b\nc c", "ab\nc |c", "'2:1", "and its next match"],
  [`/z${enter}`, "ab\nc|d\nef", "ab\nc|d\nef", "'1:1", "but not one that finds nothing"],
  ["}", "ab\nc|d\n\nef", "ab\ncd\n|\nef", "'2:2", "and }"],
  ["{", "ab\n\ncd\ne|f", "ab\n|\ncd\nef", "'4:2", "and {"],
  ["m'j``", "a|b\ncd", "a|b\ncd", "'2:2", "m' sets it"],
  ["m`j``", "a|b\ncd", "a|b\ncd", "'2:2", "and so does m`"],
  ["yG", "ab\nc|d\nef", "ab\nc|d\nef", "'1:1", "not when the cursor comes back"],
  ["x G u ``", "ab\nc|d\nef", "ab\ncd\n|ef", "'2:2", "an undo is a jump"],
  [`x G u G ${ctrlR} \`\``, "ab\nc|d\nef", "ab\nc\n|ef", "'2:1", "and a redo"],
]

/** Marks as motions, after an operator and in visual mode. */
export const motionCases: readonly MarkCase[] = [
  ["majjd'a", "ab\nc|d\nef\ngh\nij", "ab\n|ij", "'1:1", "whole lines"],
  ["majjkd'a", "ab\nc|d\nef\ngh", "ab\n|gh", "'1:1", "upwards"],
  ["makd'a", "ab\nc|d\nef", "|ef", "", "downwards"],
  ["mak0d`a", "ab\nc|d\nef", "|d\nef", "a1:2 '1:1", "up to the place, which stays"],
  ["ma0d`a", "one t|wo", "|wo", "a1:6 '1:1", "in one line"],
  ["ma$d`a", "one t|wo x", "one t|x", "a1:6 '1:9", "backwards"],
  ["ma$y`aP", "one t|wo x", "one two| wo x", "a1:6 '1:9", "yanked"],
  [`ma0c\`ax${esc}`, "one t|wo", "|xwo", "a1:6 '1:1", "changed"],
  [`majc'ax${esc}`, "a|b\ncd\nef", "|x\nef", "a1:2 '1:1", "lines changed"],
  ["d'b", "a|b\ncd", "a|b\ncd", "'1:1", "without the mark, nothing"],
  ["d`b", "a|b\ncd", "a|b\ncd", "'1:1", "nor to its place"],
  ["ma0v`ad", "one t|wo", "|o", "a1:6 '1:1", "what is selected has the place"],
  ["majjV'ad", "a|b\ncd\nef\ngh", "|gh", "", "and its line"],
  [`vlma${esc}`, "a|bcd", "ab|cd", "a1:3 '1:1", "set while text is selected"],
  ["majd'a .", "a|b\ncd\nef", "|ef", "", "a dot needs the mark again"],
  ["majjd'a majjd'a", "a|b\ncd\nef\ngh\nij\nkl\nmn", "|mn", "", "and finds a new one"],
  ["Gd``", "ab\nc|d\nef\ngh", "ab\n|c\ngh", "'3:1", "back to the last jump"],
  ["Gd''", "ab\nc|d\nef\ngh", "|ab", "", "and its line"],
  [`dmax${esc}`, "a|b\ncd", "ab|x\ncd", "'1:1", "m is no motion, and a then appends"],
]

/** Marks when the text changes. */
export const followCases: readonly MarkCase[] = [
  ["jmakdd", "a|b\ncd\nef", "|cd\nef", "a1:2", "a line removed above"],
  [`jmakox${esc}`, "a|b\ncd", "ab\n|x\ncd", "a3:2 '1:1", "a line added above"],
  [`maox${esc}`, "a|b\ncd", "ab\n|x\ncd", "a1:2 '1:1", "below it, it stays"],
  [`maOx${esc}`, "a|b\ncd", "|x\nab\ncd", "a2:2 '2:1", "before it, it follows"],
  [`maO${esc}`, "|\ncd", "|\n\ncd", "a2:1 '2:1", "on an empty line too"],
  ["mayyP", "a|b\ncd", "|ab\nab\ncd", "a2:2 '2:1", "lines put before it"],
  ["mayyp", "a|b\ncd", "ab\n|ab\ncd", "a1:2 '1:1", "and after it"],
  ["jmak3yyP", "a|b\ncd\nef", "|ab\ncd\nef\nab\ncd\nef", "a5:2 '4:1", "several lines"],
  ["majdd", "a|b\ncd", "|ab", "a1:2 '1:1", "the line after it is removed"],
  ["madd", "a|b\ncd", "|cd", "", "its line is removed"],
  ["majddggdd'a", "a|b\ncd\nef", "|ef", "'1:1", "and then it is not set"],
  ["jmAdd", "a|b\ncd\nef", "ab\n|ef", "A2:2 '1:1", "a capital stays at that line"],
  ["jmAdd'A", "a|b\ncd", "|ab", "A2:2 '1:1", "which can be gone"],
  ["jmakJ", "a|b\n  cd", "ab| cd", "a1:3 '1:1", "in the indent of a line that is joined"],
  ["j$makJ", "a|b\n  cd", "ab| cd", "a1:5 '1:1", "in the text of a line that is joined"],
  ["jj$makk3J", "a|b\ncd\n  ef", "ab cd| ef", "a1:8 '1:1", "in the last of several lines"],
  ["mahx", "abc|d", "ab|d", "a1:4 '1:1", "its column stays when the line changes"],
  [`mai${enter}${esc}`, "a|b\ncd", "a\n|b\ncd", "a1:2 '1:1", "and when the line is broken"],
  [
    `jma0i${backspace}${esc}`,
    "ab\nc|d\nef",
    "ab\nc|def",
    "a2:4 '1:1",
    "the line break before it is removed",
  ],
  ["jmakvjd", "a|bc\ndefg\nhi", "a|fg\nhi", "a1:3 '1:1", "what is before it in several lines"],
  ["jmajmbkkvjjd", "a|b\ncd\nef\ngh", "|a\ngh", "b1:3 '1:1", "a line in the middle of it"],
  [`jmakcjx${esc}`, "a|b\ncd\nef", "|x\nef", "'1:1", "lines changed to one"],
]

/** Marks and undo. */
export const undoCases: readonly MarkCase[] = [
  ["jma0dd u", "a|b\ncd\nef", "ab\n|cd\nef", "a2:2 '3:1", "a line that comes back has its mark"],
  [`jmadd u ${ctrlR}`, "a|b\ncd\nef", "ab\n|ef", "'2:1", "and not once it is removed again"],
  ["jmA0dd u", "a|b\ncd\nef", "ab\n|cd\nef", "A3:2 '3:1", "a capital goes with the line after"],
  ["jjmak0dd u", "a|b\ncd\nef", "ab\n|cd\nef", "a3:2 '3:1", "below a line that comes back"],
  [`ox${esc} jma u`, "a|b\ncd", "a|b\ncd", "a2:1 '2:1", "set after the change"],
  [`ox${esc} ma u`, "a|b\ncd", "a|b\ncd", "'1:1", "on a line that goes away"],
  ["jmaj0dd gg ma u", "a|b\ncd\nef\ngh", "ab\ncd\n|ef\ngh", "a2:2 '1:1", "moved after the change"],
  ["jmakJ u", "a|b\n  cd", "a|b\n  cd", "a2:2", "a line that was joined"],
]

/** Every case of one buffer. */
export const markCases: readonly MarkCase[] = [
  ...jumpCases,
  ...backCases,
  ...motionCases,
  ...followCases,
  ...undoCases,
]

/** The two buffers of a case, with their cursors. */
export const firstBuffer = "a1\na|2\na3\na4\na5"
export const secondBuffer = "b1\nb2\nb3\nb|4\nb5"

const first = firstBuffer.replace("|", "")
const second = secondBuffer.replace("|", "")

/** A capital mark of another buffer. */
export const buffersCases: readonly BuffersCase[] = [
  ["mA", "'A", [], ["a1\n|a2\na3\na4\na5", second], "its line"],
  ["mAG", "`A", [], ["a1\na|2\na3\na4\na5", second], "its exact place"],
  ["ma", "'a", [], [first, "b1\nb2\nb3\nb|4\nb5"], "a small one is not seen"],
  ["mA", "mAgg'A", [], [first, "b1\nb2\nb3\n|b4\nb5"], "there is only one of a name"],
  ["mA", "d'A", [], [first, "b1\nb2\nb3\nb|4\nb5"], "an operator cannot go there"],
  ["mA", "v`Ax", [], ["a1\n|a\na3\na4\na5", second], "what was selected no longer is"],
  [
    `mAggOx${esc}`,
    "`A",
    [],
    ["x\na1\na|2\na3\na4\na5", second],
    "it followed the text of its buffer",
  ],
  ["mAdd", "`A", [], ["a1\na|3\na4\na5", second], "its line was removed"],
  ["mA", "x`A.", [], ["a1\n|a\na3\na4\na5", "b1\nb2\nb3\nb\nb5"], "a dot goes on there"],
]

/** Marks in a macro. */
export const macroCases: readonly BuffersCase[] = [
  ["", "qamajx`aq @a", [], [first, "b1\nb2\nb3\nb|4\n"], "recorded with its name"],
  ["", "@a", ["axmaGx`ax"], [first, "b1\nb2\nb3\n|\n5"], "set and used while it is played"],
  ["", "@a", ["ax'bx"], [first, "b1\nb2\nb3\n|b\nb5"], "one that is not set stops it"],
  ["", "@a", ["axd'bx"], [first, "b1\nb2\nb3\n|b\nb5"], "after an operator too"],
  ["mA", "@a", ["a0x`Axjx"], ["a1\na\n|3\na4\na5", "b1\nb2\nb3\n4\nb5"], "it goes on there"],
  ["mA", "@a u", ["a0x`Axjx"], ["a1\na|2\na3\na4\na5", "b1\nb2\nb3\n4\nb5"], "undo is there"],
  [
    "mA",
    "mB2@a",
    ["a0x`Axj`Bxj"],
    ["a1\n\na3\na4\na5", "b1\nb2\nb3\n\n|5"],
    "and it can come back, with its count",
  ],
  ["mA", "@a", ["axd'Ax"], [first, "b1\nb2\nb3\n|b\nb5"], "not with an operator"],
  ["mA", "qa`Axq @a", [], ["a1\n|\na3\na4\na5", second], "recorded in two buffers"],
  ["mA", "qa0mAxjq @a", [], [first, "b1\nb2\nb3\n4\n|5"], "a capital set while it is played"],
]
