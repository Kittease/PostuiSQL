import assert from "node:assert/strict"
import { test } from "node:test"
import { saslprep } from "./saslprep.ts"
import * as tables from "./saslprep-tables.ts"

const cases: [name: string, password: string, expected: string][] = [
  // The examples of RFC 4013, section 3.
  ["a soft hyphen is removed", "I\u00adX", "IX"],
  ["ASCII does not change", "user", "user"],
  ["the case is kept", "USER", "USER"],
  ["a compatibility character is replaced", "\u00aa", "a"],
  ["a Roman numeral becomes letters", "\u2168", "IX"],
  // The RFC refuses the next two. PostgreSQL uses them as they are, and tests it in
  // src/test/authentication/t/002_saslprep.pl.
  ["a control character is kept", "foo\u0007bar", "foo\u0007bar"],
  ["mixed directions are kept", "\u06271", "\u06271"],

  ["accents are composed and spaces become ASCII", "cafe\u0301\u00a0\ufb01n", "café fin"],
  ["a text from right to left is normalised", "\u0627\ufefb\u0627", "\u0627\u0644\u0627\u0627"],
  ["left-to-right inside right-to-left is kept", "\u0627a\ufefb", "\u0627a\ufefb"],
  ["a digit is allowed between right-to-left", "\u0627\u00b2\ufefb", "\u06272\u0644\u0627"],
  ["a control character keeps the rest as it is", "\ufb01\u0007", "\ufb01\u0007"],
  ["a character newer than Unicode 3.2 keeps the rest too", "\ufb01\u0221", "\ufb01\u0221"],
  ["half of a surrogate pair keeps the rest too", "\ufb01\ud800", "\ufb01\ud800"],
  ["characters above U+FFFF are read whole", "\u{1d400}", "A"],
  ["a password of removed characters only is kept", "\u00ad\u200d", "\u00ad\u200d"],
  ["an empty password stays empty", "", ""],
]
for (const [name, password, expected] of cases) {
  test(name, () => {
    assert.equal(saslprep(password), expected)
  })
}

test("the tables are sorted ranges, as the search needs", () => {
  for (const [name, ranges] of Object.entries(tables)) {
    assert.equal(ranges.length % 2, 0, name)
    for (let index = 1; index < ranges.length; index++) {
      const [previous = 0, current = 0] = ranges.slice(index - 1, index + 1)
      const sorted = index % 2 === 0 ? previous < current : previous <= current
      assert.ok(sorted, `${name}[${index}]`)
    }
  }
})
