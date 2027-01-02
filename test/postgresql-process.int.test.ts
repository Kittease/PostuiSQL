// SQLite needs a process for each connection. A session of PostgreSQL must never pay for it, also when
// both engines are there.
import assert from "node:assert/strict"
import { test } from "node:test"
import type { EngineDriver } from "../src/core/index.ts"
import { createServerServices } from "../src/engines/drivers.ts"
import { createPostgresqlDriver } from "../src/engines/postgresql/postgresql.driver.ts"
import { runningOwners } from "../src/engines/sqlite/owner-process.ts"
import { createConnectionService } from "../src/engines/sqlite/service.ts"
import { connectionsTo, patient } from "./helpers/connection.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { fileTarget, newFile, withFolder } from "./helpers/sqlite.ts"

const { targetWith } = connectionsTo(createTestDatabase())

test("a session of PostgreSQL starts no process, and one of SQLite does", async () => {
  const postgresql = createPostgresqlDriver({ warn: () => {} })
  const sqlite: EngineDriver = {
    ...postgresql,
    id: "sqlite",
    connections: createConnectionService(),
  }
  const { connections, catalog } = createServerServices([sqlite, postgresql], () =>
    assert.fail("None of them has an SSH server."),
  )
  const target = targetWith()
  const connection = await connections.connect(target, target.user, patient)
  try {
    assert.deepEqual((await connection.execute("SELECT $1::int", ["1"])).rows, [["1"]])
    assert.ok((await catalog.snapshot(connection)).relations.length > 0)
    assert.deepEqual(runningOwners(), [])

    await withFolder(async (folder) => {
      const file = await connections.connect(fileTarget(newFile(folder)), null)
      assert.equal(runningOwners().length, 1)
      await file.close()
    })
  } finally {
    await connection.close()
  }
  assert.deepEqual(runningOwners(), [])
})
