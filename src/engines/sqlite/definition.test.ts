// Not run natively: scriptc compiles deepEqual only for two values of the same type.
// `catalog.test.ts` reads definitions natively.
import assert from "node:assert/strict"
import { test } from "node:test"
import {
  constraintsOf,
  indexKeysOf,
  type TableConstraints,
  terminated,
  triggerTargetOf,
} from "./definition.ts"

const nothing: TableConstraints = { primaryKey: null, uniques: [], checks: [], foreignKeys: [] }

test("a table without constraints has none", () => {
  assert.deepEqual(
    constraintsOf("CREATE TABLE t(a, b varchar(20) NOT NULL DEFAULT (1 + 1))"),
    nothing,
  )
  assert.deepEqual(constraintsOf("CREATE TABLE t"), nothing)
})

test("the constraints of the columns and of the table are read in their order", () => {
  const sql = `CREATE TABLE "a (b), check" (
    id INTEGER CONSTRAINT "the key" PRIMARY KEY AUTOINCREMENT,
    [check] TEXT COLLATE NOCASE UNIQUE ON CONFLICT REPLACE,
    parent INT CONSTRAINT up REFERENCES "check"(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED,
    total GENERATED ALWAYS AS (id * 2) STORED CHECK (total >= 0),
    CONSTRAINT pair UNIQUE (parent COLLATE NOCASE DESC, "check"),
    CONSTRAINT [both] FOREIGN KEY (parent, "check") REFERENCES other (x, y),
    FOREIGN KEY (parent) REFERENCES other
  ) WITHOUT ROWID, STRICT`
  assert.deepEqual(constraintsOf(sql), {
    primaryKey: "the key",
    uniques: [
      { name: null, columns: ["check"] },
      { name: "pair", columns: ["parent", "check"] },
    ],
    checks: [{ name: "total >= 0", definition: "CHECK (total >= 0)" }],
    foreignKeys: ["up", "both", null],
  })
})

test("a check is kept as it is written, and is named by its condition without a name", () => {
  const sql = `CREATE TABLE t(a, b, -- CHECK (a = 1)
    CHECK( a <> ')' /* ( */ AND (b) ), CONSTRAINT 'it''s' CHECK (a IN (1, 2)))`
  assert.deepEqual(constraintsOf(sql).checks, [
    { name: "a <> ')' /* ( */ AND (b)", definition: "CHECK ( a <> ')' /* ( */ AND (b) )" },
    { name: "it's", definition: "CHECK (a IN (1, 2))" },
  ])
})

test("a name holds until the next comma, and constraints need no comma between them", () => {
  const sql = `CREATE TABLE t(a CONSTRAINT x NOT NULL CHECK (a > 0) CHECK (a < 9), b CHECK (b),
    CHECK (a) CONSTRAINT z CHECK (b) UNIQUE (a, b))`
  const { checks, uniques } = constraintsOf(sql)
  assert.deepEqual(
    checks.map(({ name }) => name),
    ["x", "x", "b", "a", "z"],
  )
  assert.deepEqual(uniques, [{ name: "z", columns: ["a", "b"] }])
})

test("the keys of an index are those that are written", () => {
  assert.deepEqual(
    indexKeysOf(
      `CREATE INDEX "i (" ON t (a, (b + 1) /* , */ DESC , ifnull(a, ',') ) WHERE (a > 3)`,
    ),
    ["a", "(b + 1) /* , */ DESC", "ifnull(a, ',')"],
  )
})

test("a trigger says what it is on", () => {
  assert.deepEqual(
    triggerTargetOf(`CREATE TRIGGER "on" AFTER UPDATE OF a, b ON main."my t" BEGIN SELECT 1; END`),
    { schema: "main", name: "my t" },
  )
  assert.deepEqual(triggerTargetOf("CREATE TRIGGER g INSERT on v BEGIN SELECT 1; END"), {
    schema: null,
    name: "v",
  })
})

test("a semicolon ends a statement, even after a comment", () => {
  assert.equal(terminated("CREATE TABLE t(a)"), "CREATE TABLE t(a);")
  assert.equal(terminated("CREATE VIEW v AS SELECT '--'"), "CREATE VIEW v AS SELECT '--';")
  assert.equal(
    terminated("CREATE VIEW v AS SELECT 1 -- one"),
    "CREATE VIEW v AS SELECT 1 -- one\n;",
  )
})
