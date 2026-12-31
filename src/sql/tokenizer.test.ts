import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { timeLimit } from "../../test/helpers/speed.ts"
import { tokenize } from "../engines/postgresql/sql.ts"
import type { TokenKind } from "./tokenizer.ts"

/** The tokens of `sql` as `[kind, text]`, without the spaces. */
function read(sql: string): [TokenKind, string][] {
  return tokenize(sql)
    .filter((token) => token.kind !== "whitespace")
    .map((token) => [token.kind, token.text])
}

function assertLossless(sql: string): void {
  const tokens = tokenize(sql)
  assert.equal(tokens.map((token) => token.text).join(""), sql)
  let offset = 0
  for (const token of tokens) {
    assert.equal(token.start, offset)
    assert.ok(token.end > token.start, `empty token at ${offset} in ${JSON.stringify(sql)}`)
    assert.equal(token.text, sql.slice(token.start, token.end))
    offset = token.end
  }
  assert.equal(offset, sql.length)
}

const report = `-- @title Revenue by month
-- @param since date = 2026-01-01
WITH paid AS MATERIALIZED (
  SELECT o.id, o."Total", o.meta ->> 'channel' AS channel
  FROM public.orders o
  WHERE created_at >= :since AND status <> ALL ('{new,void}'::text[]) /* not /* yet */ paid */
)
SELECT to_char(created_at, 'Mon') AS month, sum(total) * 1.5e-3 AS revenue
FROM paid
GROUP BY 1 LIMIT $1;
`

const fixtures: Record<string, string> = {
  empty: "",
  report,
  "Windows line breaks": report.replaceAll("\n", "\r\n"),
  "function body": `CREATE FUNCTION f(a int) RETURNS int LANGUAGE plpgsql AS $body$
BEGIN
  -- it's fine; $$ too
  RETURN a + 1;
END $body$;`,
  strings: `SELECT 'it''s', E'\\'', E'a\\\\', B'01', X'fF', N'n', U&'\\0061', $$a'b$$, ''`,
  names: `SELECT "a""b", U&"d\\0061t", état, a$b, 名前 FROM "Weird Table"`,
  "other scripts and emoji": "SELECT '👩‍💻', 👩‍💻 -- 👩‍💻\n",
  "not SQL": "\\d+ {orders} $ \u0000 \u0007 ' \" /* $x$",
  "unterminated string": "SELECT 'abc\nFROM t; ",
  "unterminated escape string": "SELECT E'abc\\'",
  "escape string ending in a backslash": "SELECT E'abc\\",
  "unterminated dollar quote": "SELECT $a$ b $$ c $b$",
  "unterminated name": 'SELECT "abc FROM t',
  "unterminated comment": "SELECT /* a /* b */ c",
}

describe("lossless", () => {
  for (const [name, sql] of Object.entries(fixtures)) {
    test(`${name}, and cut at every offset`, () => {
      for (let length = 0; length <= sql.length; length += 1) {
        assertLossless(sql.slice(0, length))
        assertLossless(sql.slice(length))
      }
    })
  }

  test("any sequence of SQL fragments", () => {
    const fragments =
      "' '' \" $ $$ $a$ $1 : :: := :a E' U&' U&\" \\ -- /* */ / * - + @ = . .. 1 1e 0x a _ é \n { ( ; , 👍"
        .split(" ")
        .concat(" ")
    // A fixed linear congruential generator: a failure can be replayed.
    let seed = 1
    for (let round = 0; round < 5000; round += 1) {
      let sql = ""
      for (let count = 0; count < 12; count += 1) {
        seed = (seed * 1103515245 + 12345) % 2147483648
        sql += fragments[Math.floor((seed / 2147483648) * fragments.length)]
      }
      assertLossless(sql)
    }
  })
})

describe("classification", () => {
  const cases: [string, [TokenKind, string][]][] = [
    // Casts, parameters and colons
    [
      "a::int",
      [
        ["identifier", "a"],
        ["operator", "::"],
        ["identifier", "int"],
      ],
    ],
    [":name", [["named-parameter", ":name"]]],
    [
      ":since::date",
      [
        ["named-parameter", ":since"],
        ["operator", "::"],
        ["identifier", "date"],
      ],
    ],
    [
      "f(a := :a)",
      [
        ["identifier", "f"],
        ["punctuation", "("],
        ["identifier", "a"],
        ["operator", ":="],
        ["named-parameter", ":a"],
        ["punctuation", ")"],
      ],
    ],
    [
      "a[1:2]",
      [
        ["identifier", "a"],
        ["punctuation", "["],
        ["number", "1"],
        ["punctuation", ":"],
        ["number", "2"],
        ["punctuation", "]"],
      ],
    ],
    ["$1", [["positional-parameter", "$1"]]],
    [
      "$12+$3",
      [
        ["positional-parameter", "$12"],
        ["operator", "+"],
        ["positional-parameter", "$3"],
      ],
    ],

    // Strings
    ["'it''s'", [["string", "'it''s'"]]],
    [
      "'a\\' b",
      [
        ["string", "'a\\'"],
        ["identifier", "b"],
      ],
    ],
    ["E'\\''", [["string", "E'\\''"]]],
    [
      "e'\\\\' b",
      [
        ["string", "e'\\\\'"],
        ["identifier", "b"],
      ],
    ],
    ["E'a''b'", [["string", "E'a''b'"]]],
    ["B'01'", [["string", "B'01'"]]],
    ["x'fF'", [["string", "x'fF'"]]],
    ["N'n'", [["string", "N'n'"]]],
    ["U&'\\0061'", [["string", "U&'\\0061'"]]],
    [
      "some'a'",
      [
        ["keyword", "some"],
        ["string", "'a'"],
      ],
    ],
    ["$$it's; -- :a$$", [["string", "$$it's; -- :a$$"]]],
    ["$tag$ a $$ b $other$ $tag$", [["string", "$tag$ a $$ b $other$ $tag$"]]],
    ["a$b$c", [["identifier", "a$b$c"]]],
    [
      "E'a' -- c\n '\\'' b",
      [
        ["string", "E'a'"],
        ["line-comment", "-- c"],
        ["string", "'\\''"],
        ["identifier", "b"],
      ],
    ],
    [
      "E'a' '\\' b",
      [
        ["string", "E'a'"],
        ["string", "'\\'"],
        ["identifier", "b"],
      ],
    ],

    // Names and keywords
    ['"a""b"', [["quoted-identifier", '"a""b"']]],
    ['U&"d\\0061t"', [["quoted-identifier", 'U&"d\\0061t"']]],
    ["état_1", [["identifier", "état_1"]]],
    [
      "Select FROM",
      [
        ["keyword", "Select"],
        ["keyword", "FROM"],
      ],
    ],
    [
      "o.order",
      [
        ["identifier", "o"],
        ["punctuation", "."],
        ["identifier", "order"],
      ],
    ],
    [
      "select name, type, key",
      [
        ["keyword", "select"],
        ["identifier", "name"],
        ["punctuation", ","],
        ["identifier", "type"],
        ["punctuation", ","],
        ["identifier", "key"],
      ],
    ],
    [
      "create type primary /* c */ key",
      [
        ["keyword", "create"],
        ["keyword", "type"],
        ["keyword", "primary"],
        ["block-comment", "/* c */"],
        ["keyword", "key"],
      ],
    ],
    [
      "time at time zone",
      [
        ["identifier", "time"],
        ["keyword", "at"],
        ["keyword", "time"],
        ["keyword", "zone"],
      ],
    ],

    // Numbers
    ...["42", "1_000", "1.5", "1.", ".5", "1e10", "1.5E-3", "0xFf", "0o17", "0b1_0"].map(
      (text): [string, [TokenKind, string][]] => [text, [["number", text]]],
    ),
    [
      "1..10",
      [
        ["number", "1"],
        ["punctuation", ".."],
        ["number", "10"],
      ],
    ],
    [
      "1e",
      [
        ["number", "1"],
        ["identifier", "e"],
      ],
    ],

    // Operators and punctuation
    ...["->>", "#>>", "@>", "<>", "!=", "<=", "=>", "||", "?|", "@-", "*"].map(
      (text): [string, [TokenKind, string][]] => [text, [["operator", text]]],
    ),
    [
      "a=-1",
      [
        ["identifier", "a"],
        ["operator", "="],
        ["operator", "-"],
        ["number", "1"],
      ],
    ],
    [
      "1+/*c*/2*--d",
      [
        ["number", "1"],
        ["operator", "+"],
        ["block-comment", "/*c*/"],
        ["number", "2"],
        ["operator", "*"],
        ["line-comment", "--d"],
      ],
    ],
    [
      "(a);",
      [
        ["punctuation", "("],
        ["identifier", "a"],
        ["punctuation", ")"],
        ["punctuation", ";"],
      ],
    ],
    [
      "{$",
      [
        ["unknown", "{"],
        ["unknown", "$"],
      ],
    ],

    // Comments
    [
      "/* a /* b */ c */ d",
      [
        ["block-comment", "/* a /* b */ c */"],
        ["identifier", "d"],
      ],
    ],
    [
      "-- it's :a\r\nb",
      [
        ["line-comment", "-- it's :a"],
        ["identifier", "b"],
      ],
    ],
  ]
  for (const [sql, expected] of cases) {
    test(JSON.stringify(sql), () => assert.deepEqual(read(sql), expected))
  }

  test("whitespace is one token with its line breaks", () => {
    assert.deepEqual(tokenize(" \t\r\n"), [
      { kind: "whitespace", text: " \t\r\n", start: 0, end: 4, closed: true },
    ])
  })
})

describe("closed", () => {
  const unterminated: [string, TokenKind][] = [
    ["'a; b", "string"],
    ["'a''", "string"],
    ["E'a\\'", "string"],
    ["$a$ b $$", "string"],
    ['"a b', "quoted-identifier"],
    ["/* a /* b */", "block-comment"],
  ]
  for (const [sql, kind] of unterminated) {
    test(`${sql} is one token that is not closed`, () => {
      assert.deepEqual(tokenize(sql), [
        { kind, text: sql, start: 0, end: sql.length, closed: false },
      ])
    })
  }

  test("every token of a complete text is closed", () => {
    assert.ok(tokenize(report).every((token) => token.closed))
  })
})

test("tokenizes 100 KB in under 20 ms", () => {
  const sql = report.repeat(Math.ceil(100_000 / report.length))
  // The best of several runs, so that a busy machine does not fail the test.
  let best = Number.POSITIVE_INFINITY
  for (let run = 0; run < 20; run += 1) {
    const before = performance.now()
    tokenize(sql)
    best = Math.min(best, performance.now() - before)
  }
  assert.ok(best < timeLimit(20), `took ${best.toFixed(1)} ms`)
})
