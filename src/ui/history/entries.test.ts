import assert from "node:assert/strict"
import { describe, test } from "node:test"
import {
  type HistoryEntry,
  historyFileName,
  newestEntries,
  readEntries,
  writeEntry,
} from "./entries.ts"
import { hasPassword } from "./testing.ts"

function entry(sql: string): HistoryEntry {
  return { at: 1, durationMs: 2, outcome: "done", detail: "SELECT 1", sql }
}

const texts = (entries: readonly HistoryEntry[]) => entries.map(({ sql }) => sql)

describe("the file", () => {
  test("gives back what was written, line breaks included", () => {
    const entries = [entry("select 'é🐘'\n\tfrom \"a\""), entry("select 2")]
    const text = entries.map(writeEntry).join("")
    assert.equal(text.split("\n").length, 3)
    assert.deepEqual(readEntries(text), entries)
  })

  test("a damaged line is left out, and the others are read", () => {
    const good = writeEntry(entry("select 1"))
    const damaged = [
      "{",
      "null",
      "[1]",
      "3",
      '{"at":1,"durationMs":2,"outcome":"odd","detail":"","sql":"a"}',
      '{"at":"1","durationMs":2,"outcome":"done","detail":"","sql":"a"}',
      '{"at":1,"durationMs":2,"outcome":"done","detail":""}',
    ]
    assert.deepEqual(texts(readEntries(`${damaged.join("\n")}\n${good}${good.slice(0, 20)}`)), [
      "select 1",
    ])
    assert.deepEqual(readEntries(""), [])
  })
})

describe("the limits", () => {
  const entries = ["aaaa", "bbb", "cc", "d"].map(entry)

  test("the oldest statements go first", () => {
    assert.deepEqual(texts(newestEntries(entries, { statements: 2, characters: 100 })), ["cc", "d"])
    assert.deepEqual(texts(newestEntries(entries, { statements: 9, characters: 6 })), [
      "bbb",
      "cc",
      "d",
    ])
    assert.deepEqual(newestEntries(entries, { statements: 4, characters: 10 }), entries)
    assert.deepEqual(newestEntries([], { statements: 4, characters: 10 }), [])
  })
})

test("each profile has a file of its own, whose name suits every system", () => {
  const names = [
    historyFileName({ scope: "user", name: "shop" }, null),
    historyFileName({ scope: "user", name: "Shop" }, null),
    historyFileName({ scope: "repo", name: "shop" }, "/work/a/.postuisql"),
    historyFileName({ scope: "repo", name: "shop" }, "/work/b/.postuisql"),
    historyFileName({ scope: "user", name: `a:b*?"é${"x".repeat(200)}` }, null),
  ]
  assert.equal(new Set(names.map((name) => name.toLowerCase())).size, names.length)
  for (const name of names) {
    assert.match(name, /^[a-z0-9-]{1,41}-[0-9a-f]{16}\.jsonl$/)
  }
  // The repository of the working directory does not matter to a profile of the user.
  assert.equal(names[0], historyFileName({ scope: "user", name: "shop" }, "/work/a/.postuisql"))
})

describe("a statement with a password", () => {
  for (const sql of [
    "alter role ada password 'hunter2'",
    "CREATE USER ada WITH ENCRYPTED PASSWORD /* new */ E'hunter2'",
    "create user mapping for ada server s options (user 'ada', password 'hunter2')",
    "update users set password = 'hunter2'",
    "update users set \"userPassword\" = 'hunter2'",
    "select dblink_connect('host=a user=b password=hunter2')",
    "create subscription s connection 'postgres://ada:hunter2@db/shop' publication p",
    "do $$ begin execute 'alter role ada password ''hunter2'''; end $$",
  ]) {
    test(sql, () => assert.equal(hasPassword(sql), true))
  }

  test("is not mistaken for one that only names it", () => {
    for (const sql of [
      "select password from users where name = 'ada'",
      "alter role ada password null",
      "select 'https://example.com/a@b'",
      "select 'postgres://ada@db/shop'",
      "select id -- password 'x'\nfrom users",
    ]) {
      assert.equal(hasPassword(sql), false, sql)
    }
  })
})
