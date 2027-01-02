// What the admin queries of every engine have in common, without a server. What they answer is checked
// by `test/engines/admin-checks.ts`.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { parseSnippetHeader } from "../config/snippet-header.ts"
import type { AdminQuery } from "../core/index.ts"
import { splitStatements } from "../sql/statements.ts"
import { engines } from "./index.ts"

const withoutRoles =
  "SQLite has no roles: who may read or write the file is decided by its permissions on the disk."

for (const { name, admin, dialect } of engines) {
  const { tables, indexes, databases } = admin.sizes
  const sizes: readonly AdminQuery[] = [tables, indexes, databases]

  describe(`the admin queries of ${name}`, () => {
    test("are one statement that only reads, or a sentence", () => {
      for (const { sql, missing } of [...sizes, admin.roles, admin.grants]) {
        if (sql === null) {
          assert.match(missing, /^[A-Z].*\.$/)
          continue
        }
        assert.equal(missing, "")
        assert.ok(!sql.endsWith(";"))
        const [statement, ...others] = splitStatements(sql, dialect)
        assert.equal(others.length, 0)
        assert.ok(statement !== undefined)
        // The grid filters and sorts it as the rows of any other query.
        assert.deepEqual(
          [statement.kind, statement.writes, statement.risks, statement.wrappable],
          ["select", false, [], true],
          sql,
        )
      }
    })

    test("draw the sizes", () => {
      for (const { sql } of sizes) {
        const { metadata, problems } = parseSnippetHeader(sql ?? "")
        assert.deepEqual(problems, [])
        assert.deepEqual(metadata.chart, {
          type: "hbar-stacked",
          x: "name",
          y: ["total_mb"],
          series: null,
          decimals: null,
        })
      }
    })

    test("have the sessions, or say why there are none", () => {
      assert.match(admin.withoutSessions, admin.sessions === null ? /^[A-Z].*\.$/ : /^$/)
    })
  })
}

test("SQLite gives its sentence for the roles and the grants, and the others have both", () => {
  for (const { id, admin } of engines) {
    const expected = id === "sqlite" ? withoutRoles : ""
    assert.deepEqual([admin.roles.missing, admin.grants.missing], [expected, expected], id)
  }
})
