// What vim 9.1 does with its text objects. Every expected text was given by vim itself, patches 1 to
// 1752, with its default options: `node scripts/vim-cases.ts` asks the vim of the machine again.

/**
 * What is typed on a text, and what becomes of it. The cursor is at `|`. In the register, whole lines
 * end with a line break. Spaces in the keys are not typed: they only separate commands, since vim
 * forgets what was typed after a command that fails.
 */
export type VimCase = readonly [
  keys: string,
  before: string,
  after: string,
  register: string,
  why: string,
]

const esc = "\x1b"

/** What the four ways to use an object do to it, wherever the cursor is in it. */
interface Use {
  readonly object: string
  /** The text with the cursor at the start of the object, in the middle and at the end. */
  readonly places: readonly [start: string, middle: string, end: string]
  readonly deleted: string
  /** The text once the object is replaced by an X. */
  readonly changed: string
  readonly yanked: string
  readonly register: string
}

const uses: readonly Use[] = [
  {
    object: "iw",
    places: ["select |total, x", "select to|tal, x", "select tota|l, x"],
    deleted: "select |, x",
    changed: "select |X, x",
    yanked: "select |total, x",
    register: "total",
  },
  {
    object: "aw",
    places: ["a |total b", "a to|tal b", "a tota|l b"],
    deleted: "a |b",
    changed: "a |Xb",
    yanked: "a |total b",
    register: "total ",
  },
  {
    object: "iW",
    places: ["a |o.id, b", "a o.|id, b", "a o.id|, b"],
    deleted: "a | b",
    changed: "a |X b",
    yanked: "a |o.id, b",
    register: "o.id,",
  },
  {
    object: "aW",
    places: ["a |o.id, b", "a o.|id, b", "a o.id|, b"],
    deleted: "a |b",
    changed: "a |Xb",
    yanked: "a |o.id, b",
    register: "o.id, ",
  },
  {
    object: "i(",
    places: ["f|(a, b) x", "f(a|, b) x", "f(a, b|) x"],
    deleted: "f(|) x",
    changed: "f(|X) x",
    yanked: "f(|a, b) x",
    register: "a, b",
  },
  {
    object: "a(",
    places: ["f|(a, b) x", "f(a|, b) x", "f(a, b|) x"],
    deleted: "f| x",
    changed: "f|X x",
    yanked: "f|(a, b) x",
    register: "(a, b)",
  },
  {
    object: "i[",
    places: ["t|[1 + 2] x", "t[1 |+ 2] x", "t[1 + 2|] x"],
    deleted: "t[|] x",
    changed: "t[|X] x",
    yanked: "t[|1 + 2] x",
    register: "1 + 2",
  },
  {
    object: "a[",
    places: ["t|[1 + 2] x", "t[1 |+ 2] x", "t[1 + 2|] x"],
    deleted: "t| x",
    changed: "t|X x",
    yanked: "t|[1 + 2] x",
    register: "[1 + 2]",
  },
  {
    object: "i{",
    places: ["'|{1,2}'", "'{1|,2}'", "'{1,2|}'"],
    deleted: "'{|}'",
    changed: "'{|X}'",
    yanked: "'{|1,2}'",
    register: "1,2",
  },
  {
    object: "a{",
    places: ["'|{1,2}'", "'{1|,2}'", "'{1,2|}'"],
    deleted: "'|'",
    changed: "'|X'",
    yanked: "'|{1,2}'",
    register: "{1,2}",
  },
  {
    object: "i<",
    places: ["a |<b c> d", "a <b| c> d", "a <b c|> d"],
    deleted: "a <|> d",
    changed: "a <|X> d",
    yanked: "a <|b c> d",
    register: "b c",
  },
  {
    object: "a<",
    places: ["a |<b c> d", "a <b| c> d", "a <b c|> d"],
    deleted: "a | d",
    changed: "a |X d",
    yanked: "a |<b c> d",
    register: "<b c>",
  },
  {
    object: "i'",
    places: ["x = |'Ann Lee' or", "x = 'Ann| Lee' or", "x = 'Ann Lee|' or"],
    deleted: "x = '|' or",
    changed: "x = '|X' or",
    yanked: "x = '|Ann Lee' or",
    register: "Ann Lee",
  },
  {
    object: "a'",
    places: ["x = |'Ann Lee' or", "x = 'Ann| Lee' or", "x = 'Ann Lee|' or"],
    deleted: "x = |or",
    changed: "x = |Xor",
    yanked: "x = |'Ann Lee' or",
    register: "'Ann Lee' ",
  },
  {
    object: 'i"',
    places: ['from |"my table" t', 'from "my| table" t', 'from "my table|" t'],
    deleted: 'from "|" t',
    changed: 'from "|X" t',
    yanked: 'from "|my table" t',
    register: "my table",
  },
  {
    object: 'a"',
    places: ['from |"my table" t', 'from "my| table" t', 'from "my table|" t'],
    deleted: "from |t",
    changed: "from |Xt",
    yanked: 'from |"my table" t',
    register: '"my table" ',
  },
  {
    object: "i`",
    places: ["from |`my table` t", "from `my| table` t", "from `my table|` t"],
    deleted: "from `|` t",
    changed: "from `|X` t",
    yanked: "from `|my table` t",
    register: "my table",
  },
  {
    object: "a`",
    places: ["from |`my table` t", "from `my| table` t", "from `my table|` t"],
    deleted: "from |t",
    changed: "from |Xt",
    yanked: "from |`my table` t",
    register: "`my table` ",
  },
  {
    object: "ip",
    places: ["a\n\n|b\n  c\nd\n\ne", "a\n\nb\n | c\nd\n\ne", "a\n\nb\n  c\n|d\n\ne"],
    deleted: "a\n\n|\ne",
    changed: "a\n\n|X\n\ne",
    yanked: "a\n\n|b\n  c\nd\n\ne",
    register: "b\n  c\nd\n",
  },
  {
    object: "ap",
    places: ["a\n\n|b\n  c\nd\n\ne", "a\n\nb\n | c\nd\n\ne", "a\n\nb\n  c\n|d\n\ne"],
    deleted: "a\n\n|e",
    changed: "a\n\n|X\ne",
    yanked: "a\n\n|b\n  c\nd\n\ne",
    register: "b\n  c\nd\n\n",
  },
]

/** Each object with `d`, `c`, `y` and `v`, from its start, its middle and its end. */
export const placeCases: readonly VimCase[] = uses.flatMap((use) =>
  use.places.flatMap((before, index): VimCase[] => {
    const { object, deleted, changed, yanked, register } = use
    const where = `from the ${["start", "middle", "end"][index] ?? ""}`
    return [
      [`d${object}`, before, deleted, register, where],
      [`c${object}X${esc}`, before, changed, register, where],
      [`y${object}`, before, yanked, register, where],
      [`v ${object} d`, before, deleted, register, where],
    ]
  }),
)

/** Words. */
export const wordCases: readonly VimCase[] = [
  ["diw", "a  |  b", "a|b", "    ", "the blanks, when the cursor is on them"],
  ["daw", "a | bc d", "a| d", "  bc", "the blanks and the word after them"],
  ["daw", "a b|c", "|a", " bc", "the blanks before the last word"],
  ["daw", "a b|c, d", "a|, d", " bc", "or before a word that has none after it"],
  ["daw", "  b|c", " | ", "bc", "but not an indent"],
  ["diw", "a <|= b", "a | b", "<=", "symbols together are a word"],
  ["d2iw", "|a b c", "|b c", "a ", "a count also counts the blanks"],
  ["2d2iw", "|a b c d", "|c d", "a b ", "counts multiply"],
  ["d2aw", "a |b c d", "a |d", "b c ", "a count of words with their blanks"],
  ["d3iw", "a |b\nc d", "a |d", "b\nc ", "a count crosses lines"],
  ["yiw", "a\n|\nb", "a\n|\nb", "", "nothing on an empty line"],
  ["daw", "a| ", "a| ", "", "nothing when no word follows the blanks"],
  ["v iw iw d", "|ab cd ef", "|cd ef", "ab ", "a selection grows by a word or by blanks"],
  ["v aw aw d", "|ab cd ef", "|ef", "ab cd ", "or by both"],
  ["v h iw d", "ab cd |ef", "ab |f", "cd e", "backwards when the cursor is at its start"],
  ["v h aw d", "ab cd |ef", "ab|f", " cd e", "backwards with the blanks"],
  ["V iw d", "ab |cd ef", "ab | ef", "cd", "selected lines become characters"],
  ["v3iwd", "|ab cd ef", "| ef", "ab cd", "a count in visual mode"],
]

/** Brackets. */
export const blockCases: readonly VimCase[] = [
  ["di(", "f(a, g(|b), c)", "f(a, g(|), c)", "b", "the brackets around the cursor"],
  ["di(", "f(a, g(b)|, c)", "f(|)", "a, g(b), c", "with others inside"],
  ["d2i(", "f(a, g(|b), c)", "f(|)", "a, g(b), c", "a count goes outwards"],
  ["d2a(", "f(a, g(|b), c)", "|f", "(a, g(b), c)", "a count goes outwards, brackets included"],
  ["d3i(", "f(a, g(|b), c)", "f(a, g(|b), c)", "", "nothing when there are not that many"],
  ["di)", "f(|a)", "f(|)", "a", "the closing bracket is a key too"],
  ["dib", "f(|a)", "f(|)", "a", "and so is b"],
  ["dab", "f(|a) x", "f| x", "(a)", "and ab"],
  ["da)", "f(|a) x", "f| x", "(a)", "and a)"],
  ["di]", "t[|1]", "t[|]", "1", "the closing bracket"],
  ["da]", "t[|1] x", "t| x", "[1]", "the closing bracket"],
  ["di}", "{|1}", "{|}", "1", "the closing brace"],
  ["diB", "{|1}", "{|}", "1", "B for braces"],
  ["da}", "x {|1} y", "x | y", "{1}", "the closing brace"],
  ["daB", "x {|1} y", "x | y", "{1}", "aB for braces"],
  ["di>", "<|1>", "<|>", "1", "the closing angle"],
  ["da>", "x <|1> y", "x | y", "<1>", "the closing angle"],
  ["di[", "t[a[|1]][2]", "t[a[|]][2]", "1", "nested brackets"],
  ["d2i[", "t[a[|1]][2]", "t[|][2]", "a[1]", "nested brackets with a count"],
  ["di{", '{"a": {"b": |1}}', '{"a": {|}}', '"b": 1', "nested braces"],
  ["da<", "a<b<|c>>", "a<b|>", "<c>", "nested angles"],
  ["di(", "|select f(a)", "select f(|)", "a", "outside, the next ones in the text"],
  ["ci(X\x1b", "sel|ect f()", "select f(|X)", "", "c in empty brackets inserts"],
  ["di(", "f(|)", "f(|)", "", "d in empty brackets does nothing"],
  ["di(", "f |a", "f |a", "", "nothing without brackets"],
  ["di(", "f(|a", "f(|a", "", "nothing when they are not closed"],
  ["ci(", "f |a", "f |a", "", "and c does not insert"],
  ["di(", "in (\n  |1,\n  2\n)", "in (\n|)", "  1,\n  2\n", "whole lines between two lines"],
  ["ci(X\x1b", "in (\n  |1,\n  2\n)", "in (\n|X\n)", "  1,\n  2\n", "which c replaces by one"],
  ["da(", "in (\n  |1,\n  2\n) x", "in | x", "(\n  1,\n  2\n)", "the brackets of several lines"],
  ["di(", 'f(|a, "(")', "f(|)", 'a, "("', "after the cursor, one between double quotes is text"],
  ["di(", 'f("(", |a)', 'f("(", |a)', "", "before it, one between quotes counts"],
  ["di(", "f(|a, ')')", "f(|)", "a, ')'", "a single one between quotes closes nothing"],
  ["di(", "f(|a\\)b)", "f(|)", "a\\)b", "nor one after a backslash"],
  ["v i( i( d", "f(a, g(|bc), d)", "f(|)", "a, g(bc), d", "a selection grows outwards"],
  ["v a( a( d", "f(a, g(|b), d)", "|f", "(a, g(b), d)", "brackets included"],
  ["V i( d", "f(a|b) c", "f(|) c", "ab", "selected lines become characters"],
  ["v i( d", "in (\n  |1\n)", "in (\n|)", "  1\n", "the last line break is selected"],
]

/** Quotes. */
export const quoteCases: readonly VimCase[] = [
  ["di'", "|x = 'a b'", "x = '|'", "a b", "before them, the next ones in the line"],
  ["di'", "'a', |x, 'b'", "'a'|'b'", ", x, ", "the text between two strings is between quotes too"],
  ["di'", "'a', |'b'", "'a', '|'", "b", "on a quote, the start of the line tells which string"],
  ["da'", "x ='a|b'", "x |=", "'ab'", "without blanks around"],
  ["da'", "x = 'a|b'", "x |=", " 'ab'", "the blanks before, when none are after"],
  ["ci'X\x1b", "x = '|' y", "x = '|X' y", "", "c in an empty string inserts"],
  ["di'", "x = '|' y", "x = '|' y", "", "d in an empty string does nothing"],
  ["d2i'", "x = 'a|b' y", "x = | y", "'ab'", "a count of 2 takes the quotes alone"],
  ["di'", "a |b", "a |b", "", "nothing without quotes"],
  ["di'", "a '|b\nc'", "a '|b\nc'", "", "nothing when the string ends on another line"],
  ["di'", "'a\\'|b' c", "'|' c", "a\\'b", "a backslash escapes a quote"],
  ["v i' i' d", "x 'a|b' y", "x | y", "'ab'", "typed again, it takes the quotes"],
  ["v a' a' d", "'a|b' 'cd' e", "|e", "'ab' 'cd' ", "a selection grows by a string"],
  ["V i' d", "x 'a|b' y", "x '|' y", "ab", "selected lines become characters"],
]

/**
 * A quote that is doubled, which escapes it in SQL. Vim only knows the backslash, so these are what
 * it gives with `\'` in place of `''`.
 */
export const doubledCases: readonly VimCase[] = [
  ["di'", "x = |'it''s on' or", "x = '|' or", "it''s on", "from the start"],
  ["di'", "x = 'i|t''s on' or", "x = '|' or", "it''s on", "from before the quote"],
  ["di'", "x = 'it''s |on' or", "x = '|' or", "it''s on", "from after it"],
  ["di'", "x = 'it''s on|' or", "x = '|' or", "it''s on", "from the end"],
  ["ci'X\x1b", "x = 'it''|s on' or", "x = '|X' or", "it''s on", "with c"],
  ["yi'", "x = 'it''|s on' or", "x = '|it''s on' or", "it''s on", "with y"],
  ["v i' d", "x = 'it''|s on' or", "x = '|' or", "it''s on", "with v"],
  ["da'", "x = 'it''|s on' or", "x = |or", "'it''s on' ", "with its quotes"],
  ["di'", "'a''', |'b''c'", "'a''', '|'", "b''c", "two strings"],
]

/** Paragraphs. */
export const paragraphCases: readonly VimCase[] = [
  ["dip", "a\n|\n\nb", "a\n|b", "\n\n", "the blank lines, when the cursor is on one"],
  ["dap", "a\n|\n\nb\nc\n\nd", "a\n|\nd", "\n\nb\nc\n", "the blank lines and those after them"],
  ["dap", "a\n\n\n|b\nc", "|a", "\n\nb\nc\n", "the blank lines before the last ones"],
  ["dip", "a\n \n|b\n \nc", "a\n \n| \nc", "b\n", "a line of spaces is blank"],
  ["d2ip", "|a\nb\n\nc", "|c", "a\nb\n\n", "a count also counts the blank lines"],
  ["d2ap", "|a\n\nb\n\nc", "|c", "a\n\nb\n\n", "a count of both"],
  ["d3ip", "|a\n\nb\n\nc", "|\nc", "a\n\nb\n", "an odd count"],
  ["dap", "a\n|", "a\n|", "", "nothing when no line follows the blank ones"],
  ["dip", "|a", "|", "a\n", "the only line"],
  ["v ip ip d", "a\nb|b\n\nc", "|c", "a\nbb\n\n", "a selection grows"],
  ["v ap ap d", "|a\n\nb\n\nc", "|c", "a\n\nb\n\n", "with the blank lines"],
  ["V ip d", "a\n\n|b\n\nc", "a\n\n|c", "b\n\n", "a paragraph of one line is selected already"],
  ["V k ip d", "a\nb\n\n|c", "|", "a\nb\n\nc\n", "and upwards"],
]

/** Every case, apart from those of doubled quotes. */
export const objectCases: readonly VimCase[] = [
  ...placeCases,
  ...wordCases,
  ...blockCases,
  ...quoteCases,
  ...paragraphCases,
]
