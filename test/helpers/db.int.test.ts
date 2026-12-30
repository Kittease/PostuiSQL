import assert from "node:assert/strict"
import { fork, spawnSync } from "node:child_process"
import { once } from "node:events"
import { connect } from "node:net"
import { describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { databaseExists, roleExists } from "../../scripts/database.ts"
import { createTestDatabase } from "./db.ts"

const writer = fileURLToPath(new URL("../fixtures/isolated-writer.ts", import.meta.url))
const failing = fileURLToPath(new URL("../fixtures/failing-role.ts", import.meta.url))
const { NODE_TEST_CONTEXT: _, ...env } = process.env

test("two processes get different databases and never see each other's writes", async () => {
  const children = [0, 1].map(() =>
    fork(writer, { env, stdio: ["ignore", "ignore", "inherit", "ipc"] }),
  )
  const exits = children.map((child) => once(child, "exit"))
  const message = async (child: (typeof children)[number]) =>
    String((await once(child, "message"))[0])

  const names = await Promise.all(children.map(message))
  assert.notEqual(names[0], names[1])
  assert.deepEqual(names.map(databaseExists), [true, true])

  // Both have written by now, and both databases still exist.
  const seen = Promise.all(children.map(message))
  for (const child of children) {
    child.send("read")
  }
  assert.deepEqual(
    await seen,
    names.map((name) => `written by ${name}`),
  )

  assert.deepEqual(await Promise.all(exits), [
    [0, null],
    [0, null],
  ])
  assert.deepEqual(names.map(databaseExists), [false, false], "the databases are dropped")
})

test("a role is dropped even when its test fails", async () => {
  const child = fork(failing, { env, stdio: ["ignore", "ignore", "inherit", "ipc"] })
  const exit = once(child, "exit")
  const role = String((await once(child, "message"))[0])
  assert.match(role, /^test_\d+_[0-9a-f]{8}_role_1$/)
  assert.deepEqual(await exit, [1, null], "the test fails")
  assert.equal(roleExists(role), false)
})

describe("a test database", () => {
  const db = createTestDatabase()

  test("has a URL that points to the published port", async () => {
    const url = new URL(db.url("readonly"))
    assert.equal(url.pathname, `/${db.name}`)
    assert.equal(url.username, "readonly")
    const socket = connect(Number(url.port), url.hostname)
    await once(socket, "connect")
    socket.destroy()
  })

  test("creates roles with names of its own", () => {
    const roles = [db.createRole(), db.createRole()]
    assert.deepEqual(roles, [`${db.name}_role_1`, `${db.name}_role_2`])
    assert.deepEqual(roles.map(roleExists), [true, true])
  })

  test("reports SQL errors with the message of the server", () => {
    assert.throws(() => db.psql("SELECT * FROM missing"), /relation "missing" does not exist/)
  })
})

test("says what to do when the server is not running", () => {
  // Under another project name, Compose finds no container.
  const { status, stderr } = spawnSync(process.execPath, [writer], {
    encoding: "utf8",
    env: { ...env, COMPOSE_PROJECT_NAME: "postuisql-not-running" },
  })
  assert.notEqual(status, 0)
  assert.match(stderr, /The development database is not running\. .*npm run db:up/)
})
