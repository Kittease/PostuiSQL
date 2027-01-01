// Which statements copy rows, and where: what a session that can only read has to know.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { RefusedError } from "../core/errors.ts"
import { splitStatements } from "../engines/postgresql/sql.ts"
import { type CopyRoute, copyRoute } from "./copy.ts"
import { checkReadOnly } from "./read-only.ts"

describe("the way a statement copies", () => {
  for (const [sql, route] of [
    ["COPY orders TO STDOUT", "to-client"],
    ["copy public.orders (id, total) to stdout with (format csv, header)", "to-client"],
    ["COPY (SELECT a FROM b WHERE c = 'TO PROGRAM') TO STDOUT", "to-client"],
    ['COPY "to" TO STDOUT', "to-client"],
    ["COPY orders TO STDIN", "to-client"],
    ["/* a */ COPY orders /* FROM */ TO -- b\n STDOUT;", "to-client"],
    ["COPY orders FROM STDIN", "from-client"],
    ["COPY orders FROM STDIN WHERE id > 3", "from-client"],
    ["COPY BINARY orders FROM STDOUT", "from-client"],
    ["COPY orders TO '/tmp/stdout'", "to-server"],
    ["COPY orders TO PROGRAM 'cat'", "to-server"],
    ["COPY (SELECT 1) TO $$stdout$$", "to-server"],
    ["COPY orders (\"from\") TO E'stdout'", "to-server"],
    ["COPY orders FROM '/tmp/orders'", "from-server"],
    ["COPY orders FROM PROGRAM 'cat'", "from-server"],
    ["COPY orders", null],
    ["SELECT 1", null],
    ["", null],
  ] satisfies [string, CopyRoute | null][]) {
    test(sql === "" ? "nothing" : sql, () => assert.equal(copyRoute(sql), route))
  }
})

describe("a session that can only read", () => {
  const check = (sql: string) => splitStatements(sql).forEach(checkReadOnly)

  for (const sql of [
    "COPY orders TO '/tmp/orders'",
    "copy (select 1) to program 'cat'",
    "SELECT 1; COPY orders TO PROGRAM 'cat' WITH (FORMAT csv)",
  ]) {
    test(`refuses ${sql}`, () => {
      assert.throws(
        () => check(sql),
        (error) =>
          error instanceof RefusedError &&
          error.message ===
            "COPY to a file or a program of the server is refused here, where statements can only read. Remove it to run the rest.",
      )
    })
  }

  // The server refuses the writes, and says it better.
  for (const sql of ["COPY orders TO STDOUT", "COPY orders FROM STDIN", "COPY a FROM 'b'"]) {
    test(`sends ${sql}`, () => check(sql))
  }
})
