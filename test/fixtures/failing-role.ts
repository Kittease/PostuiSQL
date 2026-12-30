// A test that creates a role, then fails. test/helpers/db.int.test.ts checks what is left of it.
import { test } from "node:test"
import { createTestDatabase } from "../helpers/db.ts"

const db = createTestDatabase()

test("creates a role that has privileges, then fails", () => {
  const role = db.createRole()
  db.psql(`GRANT SELECT ON newsletter_signups TO ${role}`)
  process.send?.(role)
  throw new Error("fails on purpose")
})
