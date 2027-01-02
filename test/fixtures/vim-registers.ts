// What vim 9.1 does with its registers. As in vim-objects.ts, every expected text was given by vim
// itself, patches 1 to 1752, and `node scripts/vim-cases.ts` asks the vim of the machine again. Keys
// without a character are the bytes that a terminal sends.

/**
 * Keys typed on a text whose cursor is at `|`, the text and the cursor after them, every register that
 * is not empty, and what the case is about. A space between keys only separates them, for vim too. A
 * register is its name and its text, where whole lines end with a line break.
 */
export type RegisterCase = readonly [
  keys: string,
  before: string,
  after: string,
  registers: readonly string[],
  why: string,
]

const esc = "\x1b"
const enter = "\r"
const backspace = "\x7f"
const ctrlR = "\x12"

/** What is yanked. */
export const yankCases: readonly RegisterCase[] = [
  ["yw", "|one two", "|one two", ['"one ', "0one "], "a word goes to 0"],
  ["yy", "|one\ntwo", "|one\ntwo", ['"one\n', "0one\n"], "and so does a line"],
  ["yj", "|a\nb\nc", "|a\nb\nc", ['"a\nb\n', "0a\nb\n"], "and lines"],
  ['"ayw', "|one two", "|one two", ['"one ', "aone "], "a word in a"],
  ['"ayy', "|one\ntwo", "|one\ntwo", ['"one\n', "aone\n"], "a line in a"],
  ['"ayj', "|a\nb\nc", "|a\nb\nc", ['"a\nb\n', "aa\nb\n"], "lines in a"],
  ['yy "ayw', "|one two", "|one two", ['"one ', "0one two\n", "aone "], "0 stays without a name"],
  ['"ayw "byy', "|one two", "|one two", ['"one two\n', "aone ", "bone two\n"], "two registers"],
  ['"ayiw', "one t|wo", "one |two", ['"two', "atwo"], "a text object"],
  ['"ayip', "|a\nb", "|a\nb", ['"a\nb\n', "aa\nb\n"], "a paragraph"],
  ['"2yy', "|a\nb", "|a\nb", ['"a\n', "2a\n"], "a number can be named too"],
  ['"-yw', "|a b", "|a b", ['"a ', "-a "], "and the one of small deletions"],
  ['""yw', "|a b", "|a b", ['"a ', "0a "], "the unnamed one is 0"],
  ['"ayy', "|", "|", ['"\n', "a\n"], "an empty line"],
]

/** A capital, which adds to what the register has. */
export const addCases: readonly RegisterCase[] = [
  ['"ayw w "Ayw', "|one two three", "one |two three", ['"one two ', "aone two "], "characters"],
  ['"ayy j "Ayy', "|one\ntwo", "one\n|two", ['"one\ntwo\n', "aone\ntwo\n"], "lines"],
  [
    '"ayw j "Ayy',
    "|one\ntwo",
    "one\n|two",
    ['"one\ntwo\n', "aone\ntwo\n"],
    "a line after characters",
  ],
  [
    '"ayy j "Ayw',
    "|one\ntwo x",
    "one\n|two x",
    ['"one\ntwo \n', "aone\ntwo \n"],
    "characters after a line",
  ],
  ['"Ayw', "|one two", "|one two", ['"one ', "aone "], "in an empty register"],
  ['"Ayy', "|one\ntwo", "|one\ntwo", ['"one\n', "aone\n"], "a line in an empty register"],
  ['"ayw w "Ayw 0 "aP', "|ab cd ef", "ab cd| ab cd ef", ['"ab cd ', "aab cd "], "all of it is put"],
  ['"ayw w "Ayw 0 P', "|ab cd ef", "ab cd| ab cd ef", ['"ab cd ', "aab cd "], "without a name too"],
  [
    '"add "Add',
    "|a\nb\nc",
    "|c",
    ['"b\n', "1b\n", "2a\n", "aa\nb\n"],
    "deleted lines: without a name, only the last one",
  ],
  [
    '"adw w "Adw',
    "|one two three four",
    "two |four",
    ['"three ', "1three ", "2one ", "aone three "],
    "deleted characters",
  ],
  [
    '"add "Adw "ap',
    "|a\nb c\nd",
    "c\n|a\nb \nd",
    ['"b ', "1b ", "2a\n", "aa\nb \n"],
    "deleted characters after a line",
  ],
  [
    '"add "Add .',
    "|a\nb\nc\nd",
    "|d",
    ['"c\n', "1c\n", "2b\n", "3a\n", "aa\nb\nc\n"],
    "repeated, it adds again",
  ],
]

/** Where deletions go. */
export const deleteCases: readonly RegisterCase[] = [
  ["dd", "|a\nb", "|b", ['"a\n', "1a\n"], "a line goes to 1"],
  [
    "dd dd dd",
    "|a\nb\nc\nd",
    "|d",
    ['"c\n', "1c\n", "2b\n", "3a\n"],
    "and the ones before to 2 and 3",
  ],
  [
    "dd dd dd dd dd dd dd dd dd dd",
    "|a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk",
    "|k",
    ['"j\n', "1j\n", "2i\n", "3h\n", "4g\n", "5f\n", "6e\n", "7d\n", "8c\n", "9b\n"],
    "up to 9, and then they are lost",
  ],
  ["d2w", "|a\nb c", "|c", ['"a\nb ', "1a\nb "], "a part of two lines"],
  ["vjd", "|ab\ncd", "|d", ['"ab\nc', "1ab\nc"], "two lines in part"],
  [
    "dd dw dd",
    "|a\nb c\nd\ne",
    "|d\ne",
    ['"c\n', "1c\n", "2a\n", "-b "],
    "a part of a line leaves the numbers alone",
  ],
  ["dw", "|one two", "|two", ['"one ', "-one "], "a part of a line goes to -"],
  ["x x", "|abc", "|c", ['"b', "-b"], "characters, one after the other"],
  ["3x", "|abcd", "|d", ['"abc', "-abc"], "several characters"],
  [`cwx${esc}`, "|one two", "|x two", ['"one', "-one"], "c as d"],
  [`ccx${esc}`, "|one two\nb", "|x\nb", ['"one two\n', "1one two\n"], "cc as dd"],
  ["yw dw", "|one two", "|two", ['"one ', "0one ", "-one "], "0 keeps the yank"],
  ["yw w dd", "a\n|b c\nd", "a\n|d", ['"b c\n', "0b ", "1b c\n"], "also after a line"],
  ['"add', "|a\nb", "|b", ['"a\n', "1a\n", "aa\n"], "a line in a, and in 1"],
  ['"adw', "|one two", "|two", ['"one ', "1one ", "aone "], "characters in a, and in 1"],
  ['"ax', "|abc", "|bc", ['"a', "1a", "aa"], "a character"],
  [`"acwx${esc}`, "|one two", "|x two", ['"one', "1one", "aone"], "c"],
  ['"ad2w', "|a\nb c", "|c", ['"a\nb ', "1a\nb ", "aa\nb "], "a part of two lines in a"],
  ['dd "add', "|a\nb\nc", "|c", ['"b\n', "1b\n", "2a\n", "ab\n"], "the numbers move"],
  ['dd "bdh', "|a\nb", "|b", ['"a\n', "1a\n"], "nothing deleted, nothing moves"],
  ['"1dd', "|a\nb", "|b", ['"a\n', "1a\n", "2a\n"], "in 1, which then moves"],
  ['"3dd', "|a\nb", "|b", ['"a\n', "1a\n", "4a\n"], "in 3, which moves too"],
  ['"0dd', "|a\nb", "|b", ['"a\n', "0a\n", "1a\n"], "in 0"],
  ['""dw', "|a b", "|b", ['"a ', "0a ", "1a "], "in the unnamed one, which is 0"],
  ['"-dd', "|a\nb", "|b", ['"a\n', "1a\n", "-a\n"], "a line in -"],
  ['"2yw dd', "|a b\nc", "|c", ['"a b\n', "1a b\n", "3a "], "an empty register moves too"],
  [`d/c${enter}`, "|abc", "|c", ['"ab', "1ab", "-ab"], "up to what is searched, 1 has it too"],
  [`d/b${enter} dn`, "|abab", "|b", ['"ba', "1ba", "2a", "-ba"], "up to the next match too"],
  ["d}", "|a b", "|", ['"a b', "1a b", "-a b"], "up to a blank line too"],
  ["d{", "a b|c", "|c", ['"a b', "1a b", "-a b"], "and back to one"],
  [`y/c${enter}`, "|abc", "|abc", ['"ab', "0ab"], "a yank goes to 0 only"],
  [`"ad/c${enter}`, "|abc", "|c", ['"ab', "1ab", "aab"], "with a name"],
  ["v}d", "|ab cd", "|", ['"ab cd', "-ab cd"], "a selection is not a motion"],
]

/** The register that keeps nothing. */
export const blackHoleCases: readonly RegisterCase[] = [
  ['yw "_dw P', "|one two", "one| two", ['"one ', "0one "], "nothing is kept"],
  ['"_dd', "|a\nb", "|b", [], "a line"],
  ['"_yy', "|a", "|a", [], "a yank"],
  ['yw "_yy P', "|one two", "one| one two", ['"one ', "0one "], "the last one stays"],
  [`"_ccx${esc}`, "|a\nb", "|x\nb", [], "c"],
  ['"_x', "|ab", "|b", [], "a character"],
  ['ve"_d', "|one two", "| two", [], "a selection"],
  ['dd "_dd', "|a\nb\nc", "|c", ['"a\n', "1a\n"], "the numbers do not move"],
  ['yw "_p', "|a b", "|a b", ['"a ', "0a "], "it has nothing to put"],
]

/** What is put. */
export const putCases: readonly RegisterCase[] = [
  ['"ayw "ap', "|ab cd", "aab| b cd", ['"ab ', "aab "], "after the cursor"],
  ['"ayw "aP', "|ab cd", "ab| ab cd", ['"ab ', "aab "], "before it"],
  ['"ayy "ap', "|a\nb", "a\n|a\nb", ['"a\n', "aa\n"], "a line below"],
  ['"ayy "aP', "a|b\ncd", "|ab\nab\ncd", ['"ab\n', "aab\n"], "a line above"],
  ['"ayj j "a2p', "|a\nb\nc", "a\nb\n|a\nb\na\nb\nc", ['"a\nb\n', "aa\nb\n"], "lines, twice"],
  ['"ayw "a3P', "|ab cd", "ab ab ab| ab cd", ['"ab ', "aab "], "three times"],
  ['"ayw 2"a3P', "|ab cd", "ab ab ab ab ab ab| ab cd", ['"ab ', "aab "], "the counts multiply"],
  ['"ayw "AP', "|ab cd", "ab| ab cd", ['"ab ', "aab "], "a capital is the same register"],
  ['"ayw "byy "ap', "|ab cd", "aab| b cd", ['"ab cd\n', "aab ", "bab cd\n"], "not the last one"],
  ['yw dw "0P', "|a b", "a| b", ['"a ', "0a ", "-a "], "the last yank, after a deletion"],
  ['dd dd "2p', "|a\nb\nc", "c\n|a", ['"b\n', "1b\n", "2a\n"], "the deletion before the last"],
  [
    'dd x "-p "1p',
    "|a\nbcd",
    "cbd\n|a",
    ['"b', "1a\n", "-b"],
    "the last characters, then the last line",
  ],
  ['"ap', "|one", "|one", [], "an empty register"],
  ['yw "bp', "|a b", "|a b", ['"a ', "0a "], "an empty one is not the last one"],
  ['"ayw "ap u', "|ab cd", "|ab cd", ['"ab ', "aab "], "undone in one step"],
  ['"adiw w "ap', "|a b c", " b|a c", ['"a', "1a", "aa"], "what was deleted"],
  ['yw ""P', "|a b", "a| a b", ['"a ', "0a "], "the unnamed one"],
]

/** Counts around the name, and what forgets it. */
export const countCases: readonly RegisterCase[] = [
  ['"a3yw', "|a b c d", "|a b c d", ['"a b c ', "aa b c "], "after the name"],
  ['3"ayw', "|a b c d", "|a b c d", ['"a b c ', "aa b c "], "before it"],
  [
    '2"a3yw',
    "|a b c d e f g h",
    "|a b c d e f g h",
    ['"a b c d e f ', "aa b c d e f "],
    "both multiply",
  ],
  [
    '2"a2y2w',
    "|a b c d e f g h i",
    "|a b c d e f g h i",
    ['"a b c d e f g h ', "aa b c d e f g h "],
    "and that of the motion too",
  ],
  ['"a2dd', "|a\nb\nc", "|c", ['"a\nb\n', "1a\nb\n", "aa\nb\n"], "lines"],
  ['2"add', "|a\nb\nc", "|c", ['"a\nb\n', "1a\nb\n", "aa\nb\n"], "lines, before the name"],
  [
    '3"a2"byw',
    "|a b c d e f g h i",
    "|a b c d e f g h i",
    ['"a b c d e f ', "ba b c d e f "],
    "the last name counts, and every count",
  ],
  ['"a"byw', "|one", "|one", ['"one', "bone"], "the last name counts"],
  [
    'yy "ayw "bj p',
    "|one x\ntwo",
    "one x\ntone| wo",
    ['"one ', "0one x\n", "aone "],
    "a motion forgets the name",
  ],
  [`"a${esc} yw`, "|a b", "|a b", ['"a ', "0a "], "Escape too"],
  ['yw "! P', "|one", "on|eone", ['"one', "0one"], "a name that no register has"],
]

/** What is selected. */
export const selectionCases: readonly RegisterCase[] = [
  ['ve"ay', "|one two", "|one two", ['"one', "aone"], "characters"],
  ['V"ay', "|a\nb", "|a\nb", ['"a\n', "aa\n"], "a line"],
  ['V"ad', "|a\nb", "|b", ['"a\n', "1a\n", "aa\n"], "a deleted line"],
  ['ve"ax', "|one two", "| two", ['"one', "1one", "aone"], "x"],
  [`ve"acx${esc}`, "|one two", "|x two", ['"one', "1one", "aone"], "c"],
  ['v"a"by', "|one", "|one", ['"o', "bo"], "the last name counts"],
  ['v"awy', "|one two three", "|one two three", ['"one t', "0one t"], "a motion forgets the name"],
  ['"aviw y', "|one two", "|one two", ['"one', "0one"], "and so does v"],
  ['Vj"Ay', "|a\nb", "|a\nb", ['"a\nb\n', "aa\nb\n"], "a capital"],
  ['ve"1y', "|ab", "|ab", ['"ab', "1ab"], "a number"],
]

/** What `.` does with the register of the change. */
export const repeatedCases: readonly RegisterCase[] = [
  ['"add .', "|a\nb\nc", "|c", ['"b\n', "1b\n", "2a\n", "ab\n"], "the same register"],
  ['"adw .', "|a b c", "|c", ['"b ', "1b ", "2a ", "ab "], "characters"],
  ['"Add .', "|a\nb\nc", "|c", ['"b\n', "1b\n", "2a\n", "aa\nb\n"], "a capital adds again"],
  ['"_dw .', "|a b c", "|c", [], "nothing is kept again"],
  ['"-dw .', "|a b c", "|c", ['"b ', "1b ", "2a ", "-b "], "-"],
  ['""dw .', "|a b c", "|c", ['"b ', "0b ", "1b ", "2a "], "the unnamed one"],
  [`"acwx${esc} w .`, "|a b c", "x |x c", ['"b', "1b", "2a", "ab"], "c"],
  ['v"ad .', "|abc", "|c", ['"b', "1b", "2a", "ab"], "a selection"],
  ['"ayw "aP .', "|a b", "aa|  a b", ['"a ', "aa "], "p"],
  ['"ax 2.', "|abcd", "|d", ['"bc', "1bc", "2a", "abc"], "with a count"],
  [
    'dd dd dd "1p . .',
    "|a\nb\nc\nd",
    "d\nc\nb\n|a",
    ['"c\n', "1c\n", "2b\n", "3a\n"],
    "from 1, each one older",
  ],
  [
    'dd dd dd "1p u . u .',
    "|a\nb\nc\nd",
    "d\n|a",
    ['"c\n', "1c\n", "2b\n", "3a\n"],
    "to look for the right one",
  ],
  [
    '"8yw "9yy "8P . .',
    "|a b",
    "|a b\na b\na a b",
    ['"a b\n', "8a ", "9a b\n"],
    "9 is the last one",
  ],
  [
    '"1dd .',
    "|a\nb\nc\nd",
    "|c\nd",
    ['"b\n', "1b\n", "2a\n", "3b\n"],
    "a deletion goes to the next one too",
  ],
  ['"0yw "0P .', "|a b", "aa|  a b", ['"a ', "0a "], "0 stays"],
  ['dd dd "1p x .', "|a\nb\nc", "c\n|", ['"b', "1b\n", "2a\n", "-b"], "not after another change"],
  [
    'dw "b. .',
    "|a b c d",
    "|d",
    ['"c ', "1c ", "2b ", "-a ", "bc "],
    "a name before . is for a change without one",
  ],
  ['"adw "b.', "|a b c", "|c", ['"b ', "1b ", "2a ", "ab "], "the one of the change wins"],
  ['"adw w "ap .', "|a b c", "b ca a| ", ['"a ', "1a ", "aa "], "p repeats what it put"],
  ['x "ap .', "|abc", "|bc", ['"a', "-a"], "an empty register"],
]

/** `Ctrl+r` in insert mode. */
export const insertCases: readonly RegisterCase[] = [
  [`yw A${ctrlR}0${esc}`, "|a b", "a ba| ", ['"a ', "0a "], "characters"],
  [`yy A${ctrlR}0x${esc}`, "|ab\nc", "abab\n|x\nc", ['"ab\n', "0ab\n"], "a line has its break"],
  [`"ayw A${ctrlR}a${esc} j .`, "|a b\nc", "a ba \nca| ", ['"a ', "aa "], ". types it again"],
  [`"ayw A${ctrlR}A${esc}`, "|a b", "a ba| ", ['"a ', "aa "], "a capital is the same register"],
  [`"adw i${ctrlR}a${ctrlR}a${esc}`, "|a b", "a a| b", ['"a ', "1a ", "aa "], "twice"],
  [`"ayw 2A${ctrlR}a${esc}`, "|a b", "a ba a| ", ['"a ', "aa "], "with a count"],
  [`yw i${ctrlR}"${esc}`, "|ab c", "ab| ab c", ['"ab ', "0ab "], "the unnamed one"],
  [`x A${ctrlR}-${esc}`, "|ab", "b|a", ['"a', "-a"], "small deletions"],
  [`dd i${ctrlR}1${esc}`, "|ab\nc", "ab\n|c", ['"ab\n', "1ab\n"], "the last line deleted"],
  [`A${ctrlR}ax${esc}`, "|a b", "a b|x", [], "an empty register"],
  [`A${ctrlR}!x${esc}`, "|a b", "a b|x", [], "a name that no register has"],
  [`A${ctrlR}${esc}x${esc}`, "|ab", "ab|x", [], "Escape only cancels"],
  [
    `yw ix${ctrlR}"${backspace}${esc} w .`,
    "|ab c d",
    "xabab xa|bc d",
    ['"ab ', "0ab "],
    "Backspace erases its last character",
  ],
  [`yj o${ctrlR}0z${esc}`, "|ab\ncd", "ab\nab\ncd\n|z\ncd", ['"ab\ncd\n', "0ab\ncd\n"], "lines"],
  [`"ayw "adw i${ctrlR}a${esc} u`, "|a b", "|b", ['"a ', "1a ", "aa "], "undone in one step"],
  [`"ayw cw${ctrlR}a${esc} w .`, "|a b c", "a  a|  c", ['"b', "-b", "aa "], "after c"],
]

/** Every case. */
export const registerCases: readonly RegisterCase[] = [
  ...yankCases,
  ...addCases,
  ...deleteCases,
  ...blackHoleCases,
  ...putCases,
  ...countCases,
  ...selectionCases,
  ...repeatedCases,
  ...insertCases,
]
