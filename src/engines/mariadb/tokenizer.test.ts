// What MariaDB reads and MySQL does not. The tests of MySQL give the rest to both.
import assert from "node:assert/strict"
import { test } from "node:test"
import { tokenize } from "../../sql/tokenizer.ts"
import { mariadbDialect } from "./dialect.ts"

const cases: [sql: string, tokens: string[]][] = [
  ["/*M! a */", ["punctuation /*M!", "identifier a", "punctuation */"]],
  ["/*M!100100 a */", ["punctuation /*M!100100", "identifier a", "punctuation */"]],
  ["/*!100100 a */", ["punctuation /*!100100", "identifier a", "punctuation */"]],
  ["lateral", ["identifier lateral"]],
  ["returning current_role", ["keyword returning", "keyword current_role"]],
  ["set statement", ["keyword set", "keyword statement"]],
]

for (const [sql, tokens] of cases) {
  test(`MariaDB alone reads ${JSON.stringify(sql)}`, () => {
    const found = tokenize(sql, mariadbDialect).filter(({ kind }) => kind !== "whitespace")
    assert.deepEqual(
      found.map(({ kind, text }) => `${kind} ${text}`),
      tokens,
    )
  })
}

test("a dollar quote is not a string for MariaDB", () => {
  assert.ok(tokenize("$$a$$", mariadbDialect).every(({ kind }) => kind !== "string"))
})
