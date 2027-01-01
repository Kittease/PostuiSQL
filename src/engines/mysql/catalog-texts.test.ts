import assert from "node:assert/strict"
import { test } from "node:test"
import type { Value } from "../../core/index.ts"
import { mariadbDialect } from "../mariadb/dialect.ts"
import {
  type CatalogSource,
  checkOf,
  declarationOf,
  defaultOf,
  expressionOf,
  jsonColumnOf,
  typeNameOf,
} from "./catalog-texts.ts"
import { mysqlDialect } from "./dialect.ts"
import { typeNumberOf } from "./type-numbers.ts"

const mysql: CatalogSource = { dialect: mysqlDialect, isMariaDb: false }
const mariadb: CatalogSource = { dialect: mariadbDialect, isMariaDb: true }

const numberOf = (type: string) => typeNumberOf(type) ?? 0

/** A text as MySQL gives it in an expression: each byte is a character. */
const garbled = (text: string) => Buffer.from(text, "utf8").toString("latin1")

test("a type has no width that only says how it is shown", () => {
  const cases: [string, string][] = [
    ["int(11)", "int"],
    ["bigint(20) unsigned", "bigint unsigned"],
    ["int(5) unsigned zerofill", "int(5) unsigned zerofill"],
    ["tinyint(4)", "tinyint"],
    ["tinyint(1)", "boolean"],
    ["tinyint(1) unsigned", "tinyint unsigned"],
    ["year(4)", "year"],
    ["decimal(10,2)", "decimal(10,2)"],
    ["varchar(20)", "varchar(20)"],
    ["bit(3)", "bit(3)"],
    ["enum('int(11)','b')", "enum('int(11)','b')"],
  ]
  for (const [type, expected] of cases) {
    assert.equal(typeNameOf(type), expected)
  }
})

test("labels that the server may have changed are not declared", () => {
  assert.equal(declarationOf("enum('a','b')"), "enum('a','b')")
  assert.equal(declarationOf("enum('a','?')"), "enum")
  assert.equal(declarationOf("set('a?','b')"), "set")
  assert.equal(declarationOf("varchar(20)"), "varchar(20)")
})

test("only the check that MariaDB gives to a JSON column makes one", () => {
  assert.equal(jsonColumnOf("json_valid(`details`)"), "details")
  assert.equal(jsonColumnOf("json_valid(`a``b`)"), "a`b")
  assert.equal(jsonColumnOf("json_valid(`a`) and `b` > 0"), null)
  assert.equal(jsonColumnOf("json_valid(concat(`a`,`b`))"), null)
  assert.equal(jsonColumnOf("`a` > 0"), null)
})

test("the same default is written the same way for both servers", () => {
  // The type, then what each server says, then the SQL.
  const cases: [string, Value, Value, string | null][] = [
    ["int", null, "NULL", null],
    ["varchar(9)", null, null, null],
    ["varchar(9)", "NULL", "'NULL'", "'NULL'"],
    ["varchar(9)", "", "''", "''"],
    ["varchar(9)", "12", "'12'", "'12'"],
    ["varchar(9)", "it's \\", "'it''s \\\\'", "'it''s \\\\'"],
    ["varchar(9)", "a\nb", "'a\\nb'", "'a\\nb'"],
    ["varchar(9)", "CURRENT_TIMESTAMP", "'CURRENT_TIMESTAMP'", "'CURRENT_TIMESTAMP'"],
    ["int", "-5", "-5", "-5"],
    ["tinyint(1)", "0", "0", "0"],
    ["decimal(5,2)", "1.50", "1.50", "1.50"],
    ["bit(3)", "b'101'", "b'101'", "b'101'"],
    ["varbinary(4)", "0x6162", "x'6162'", "x'6162'"],
    ["date", "2026-01-02", "'2026-01-02'", "'2026-01-02'"],
    ["enum('a','b')", "a", "'a'", "'a'"],
    ["timestamp", "CURRENT_TIMESTAMP", "current_timestamp()", "CURRENT_TIMESTAMP"],
    ["datetime(3)", "CURRENT_TIMESTAMP(3)", "current_timestamp(3)", "CURRENT_TIMESTAMP(3)"],
  ]
  for (const [type, ofMysql, ofMariaDb, expected] of cases) {
    const oid = numberOf(type)
    assert.equal(defaultOf(ofMysql, "", oid, mysql), expected, `${type} ${ofMysql}`)
    assert.equal(defaultOf(ofMariaDb, "", oid, mariadb), expected, `${type} ${ofMariaDb}`)
  }
})

test("a default of MySQL that is an expression is not quoted", () => {
  const text = numberOf("varchar(40)")
  const generated = "DEFAULT_GENERATED"
  assert.equal(defaultOf("uuid()", generated, text, mysql), "uuid()")
  assert.equal(
    defaultOf("concat(_utf8mb4\\'a\\',_utf8mb4\\'b\\')", generated, text, mysql),
    "concat('a','b')",
  )
  assert.equal(
    defaultOf(
      "CURRENT_TIMESTAMP",
      "DEFAULT_GENERATED on update CURRENT_TIMESTAMP",
      numberOf("timestamp"),
      mysql,
    ),
    "CURRENT_TIMESTAMP",
  )
})

test("an expression of MySQL is read as it was written", () => {
  const cases: [string, string][] = [
    ["lower(`name`)", "lower(`name`)"],
    // A quote and a backslash, escaped for the string and then for the whole text.
    ["(`a` <> _utf8mb4\\'it\\\\\\'s \\\\\\\\\\')", "(`a` <> 'it\\'s \\\\')"],
    [garbled("(`né` <> _utf8mb4\\'é€日🐬\\')"), "(`né` <> 'é€日🐬')"],
    // Only what comes before a string is a character set.
    ["concat(_utf8mb4\\'_utf8mb4\\',`_utf8mb4`)", "concat('_utf8mb4',`_utf8mb4`)"],
    ["(`a` = _latin1\\'x\\')", "(`a` = _latin1'x')"],
    // Some versions do not escape it.
    ["(`a` <> _utf8mb4'x')", "(`a` <> 'x')"],
    // These bytes are not UTF-8, so the text is the real one.
    ["`né`", "`né`"],
  ]
  for (const [text, expected] of cases) {
    assert.equal(expressionOf(text, mysql), expected)
  }
  assert.equal(expressionOf("`a` <> 'it\\'s'", mariadb), "`a` <> 'it\\'s'")
})

test("a check has one pair of parentheses", () => {
  assert.equal(checkOf("(`price` >= 0)", mysql), "CHECK (`price` >= 0)")
  assert.equal(checkOf("`price` >= 0", mariadb), "CHECK (`price` >= 0)")
  assert.equal(checkOf("((`a` > 0) or (`b` > 0))", mysql), "CHECK ((`a` > 0) or (`b` > 0))")
  assert.equal(checkOf("(`a` > 0) or (`b` > 0)", mariadb), "CHECK ((`a` > 0) or (`b` > 0))")
  assert.equal(checkOf("(`a` <> _utf8mb4\\')\\')", mysql), "CHECK (`a` <> ')')")
})
