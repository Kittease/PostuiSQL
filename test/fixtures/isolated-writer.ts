// One of the two processes of the isolation test in test/helpers/db.int.test.ts. It writes,
// waits for the other process to have written too, then reports what it sees.
import { once } from "node:events"
import { test } from "node:test"
import { createTestDatabase } from "../helpers/db.ts"

const db = createTestDatabase()

test("writes, waits, reads", async () => {
  db.psql(`INSERT INTO newsletter_signups (source) VALUES ('written by ${db.name}')`)
  process.send?.(db.name)
  await once(process, "message")
  process.send?.(db.psql("SELECT source FROM newsletter_signups WHERE source LIKE 'written by %'"))
  process.disconnect()
})
