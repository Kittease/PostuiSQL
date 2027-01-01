import assert from "node:assert/strict"
import { describe, test } from "node:test"
import type { Dialect } from "../core/index.ts"
import { mariadbDialect } from "../engines/mariadb/dialect.ts"
import { mysqlDialect } from "../engines/mysql/dialect.ts"
import { postgresqlDialect } from "../engines/postgresql/dialect.ts"
import { sqliteDialect } from "../engines/sqlite/dialect.ts"
import { fragmentProblem } from "./fragment.ts"

const dialects: [name: string, dialect: Dialect][] = [
  ["PostgreSQL", postgresqlDialect],
  ["SQLite", sqliteDialect],
  ["MySQL", mysqlDialect],
  ["MariaDB", mariadbDialect],
]

const empty = "This SQL is empty. Write at least one word."
const semicolon = "A semicolon ends the statement, and this is only a part of it. Remove it."
const comment = "A comment cannot be written here. Remove it."
const openString = "A string is not closed. Write ' where it ends."
const openParenthesis = "A ( is not closed. Write ) where it ends."
const closesNothing = "A ) closes nothing. Remove it, or open it before."

function check(dialect: Dialect, cases: readonly [sql: string, problem: string | null][]): void {
  for (const [sql, problem] of cases) assert.equal(fragmentProblem(sql, dialect), problem, sql)
}

for (const [name, dialect] of dialects) {
  describe(`a piece of SQL for ${name}`, () => {
    test("is refused when it is empty", () => {
      check(dialect, [
        ["", empty],
        [" \t\n ", empty],
      ])
    })

    test("is refused with a semicolon outside of a string", () => {
      check(dialect, [
        [";", semicolon],
        ["0; drop table orders", semicolon],
        ["'a';", semicolon],
        ["(1;2)", semicolon],
      ])
    })

    test("is refused with a comment", () => {
      check(dialect, [
        ["0 -- a", comment],
        ["0 --", comment],
        ["-- a\n0", comment],
        ["0 /* a */", comment],
        ["0 /* a", comment],
        ["(0 -- )", comment],
      ])
    })

    test("is refused with a string that is not closed", () => {
      check(dialect, [
        ["'a", openString],
        ["'a''", openString],
        ["f('a)", openString],
      ])
    })

    test("is refused with a parenthesis that is not closed", () => {
      check(dialect, [
        ["numeric(10,2", openParenthesis],
        ["((1)", openParenthesis],
        ["(')'", openParenthesis],
      ])
    })

    test("is refused with a parenthesis that closes too much", () => {
      check(dialect, [
        [")", closesNothing],
        ["0), b int", closesNothing],
        ["(1)) + (2", closesNothing],
      ])
    })

    test("is accepted when it stays in its place", () => {
      check(dialect, [
        ["'a;b'", null],
        ["'it''s -- (a'", null],
        ["now()", null],
        ["numeric(10,2)", null],
        ['"a--b"', null],
        ["a - -1 > 0 and (b in (1, 2) or c is null)", null],
        ["timestamp\n  with time zone", null],
        ["'é漢🐘' || é", null],
      ])
    })
  })
}

test("the first problem is the one that is told", () => {
  check(postgresqlDialect, [
    ["(a; 'b", semicolon],
    ["a) -- b", closesNothing],
  ])
})

describe("the rules of the engine decide for", () => {
  test("strings between dollars", () => {
    check(postgresqlDialect, [
      ["$$a;b$$", null],
      ["$t$a;$$--$t$", null],
      ["$$a;b", "A string is not closed. Write $$ where it ends."],
      ["$t$a;b$$", "A string is not closed. Write $t$ where it ends."],
    ])
    check(sqliteDialect, [["$$a;b$$", semicolon]])
    check(mariadbDialect, [["$$a;b$$", semicolon]])
  })

  test("backslashes in strings", () => {
    check(postgresqlDialect, [
      ["'a\\'", null],
      ["E'a\\';'", null],
      ["E'a\\'", openString],
    ])
    check(sqliteDialect, [["'a\\'", null]])
    for (const dialect of [mysqlDialect, mariadbDialect]) {
      check(dialect, [
        ["'a\\';'", null],
        ["'a\\'", openString],
      ])
    }
  })

  test("names and strings in other quotes", () => {
    const openName = (closing: string) =>
      `A quoted name is not closed. Write ${closing} where it ends.`
    check(postgresqlDialect, [
      ['"a;b', openName('"')],
      ['U&"a', openName('"')],
    ])
    check(sqliteDialect, [
      ['"a', openName('"')],
      ["`a;b`", null],
      ["[a;(b]", null],
      ["[a", openName("]")],
    ])
    for (const dialect of [mysqlDialect, mariadbDialect]) {
      check(dialect, [
        ["`a;b`", null],
        ["`a", openName("`")],
        ['"a', 'A string is not closed. Write " where it ends.'],
      ])
    }
  })

  test("square brackets", () => {
    check(postgresqlDialect, [
      ["text[]", null],
      ["array[f(1), 2]", null],
      ["array[1", "A [ is not closed. Write ] where it ends."],
      ["1]", "A ] closes nothing. Remove it, or open it before."],
      ["f(a[1)]", "A ) is where a ] was expected. Correct it."],
    ])
  })

  test("what starts a comment", () => {
    check(postgresqlDialect, [
      ["5--1", comment],
      ["a # b", null],
      ["/* a /* b */ c", comment],
    ])
    check(sqliteDialect, [["5--1", comment]])
    for (const dialect of [mysqlDialect, mariadbDialect]) {
      check(dialect, [
        ["5--1", null],
        ["5--", comment],
        ["0 # a", comment],
      ])
    }
  })

  test("comments that the server runs", () => {
    const runs = (opening: string) =>
      `The server runs what is in a comment that starts with ${opening}. Write it without the comment.`
    for (const dialect of [mysqlDialect, mariadbDialect]) {
      check(dialect, [
        ["0 /*! , drop column b */", runs("/*!")],
        ["/*!50001 0 */", runs("/*!50001")],
        ["0 /*! + 1", runs("/*!")],
        ["'/*! a */'", null],
      ])
    }
    check(mariadbDialect, [["/*M!100100 0 */", runs("/*M!100100")]])
    check(mysqlDialect, [["/*M! 0 */", comment]])
    check(postgresqlDialect, [["/*! 0 */", comment]])
    check(sqliteDialect, [["/*! 0 */", comment]])
  })

  test("a column with the name of a command of the client", () => {
    for (const dialect of [mysqlDialect, mariadbDialect]) {
      check(dialect, [
        ["delimiter = ','", null],
        ["a = 1 or\ndelimiter <> 'b'", null],
        ["delimiter // ;", semicolon],
      ])
    }
  })
})
