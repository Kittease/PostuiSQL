// Stopping statements, on the development server. `test/connection-native.int.test.ts` compiles
// this file and runs it again as a native executable.
import assert from "node:assert/strict"
import { test } from "node:test"
import {
  connectionsTo,
  errorOf,
  pgErrorOf,
  readValue,
  same,
} from "../../test/helpers/connection.ts"
import { createTestDatabase } from "../../test/helpers/db.ts"
import { certificate, listenWithTls } from "../../test/helpers/servers.ts"
import type { Connection, SslMode, TransactionState } from "../core/connection.ts"
import { isCancelled, type PgError } from "../core/errors.ts"

const db = createTestDatabase()
const { targetWith, withConnection } = connectionsTo(db)

function connected(use: (connection: Connection) => Promise<void>): Promise<void> {
  return withConnection(targetWith(), use)
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

/** Checks that `running` is cancelled less than a second after `stop`. */
async function stopsWithin1s(running: Promise<unknown>, stop: () => void): Promise<PgError> {
  const cancelled = pgErrorOf(running)
  await pause(100)
  const started = Date.now()
  stop()
  const error = await cancelled
  const elapsed = Date.now() - started
  assert.ok(elapsed < 1000, `${elapsed} ms`)
  assert.equal(error.code, "57014")
  assert.equal(isCancelled(error), true)
  return error
}

test("cancel stops pg_sleep(30) within a second, and the connection is usable afterwards", async () => {
  await connected(async (connection) => {
    let cancelling = Promise.resolve()
    const cancel = () => {
      cancelling = connection.cancel()
    }
    const error = await stopsWithin1s(connection.query("select pg_sleep(30)"), cancel)
    assert.equal(error.message, "canceling statement due to user request")
    await cancelling
    assert.equal(connection.closed, false)
    assert.equal(await readValue(connection, "select 'usable'"), "usable")
    await stopsWithin1s(connection.execute("select pg_sleep($1)", ["30"]), cancel)
    assert.equal(await readValue(connection, "select 'usable'"), "usable")
    // Nothing is running any more.
    await connection.cancel()
    assert.equal(await readValue(connection, "select 'usable'"), "usable")
  })
})

test("a signal cancels its own statement and lets the next one run", async () => {
  await connected(async (connection) => {
    const abort = new AbortController()
    const running = connection.query("select pg_sleep(30)", { signal: abort.signal })
    const next = connection.query("select 'next'")
    await stopsWithin1s(running, () => abort.abort())
    same((await next)[0]?.rows, [["next"]])
    // Too late: that statement is over.
    const late = new AbortController()
    await connection.query("select 1", { signal: late.signal })
    const other = connection.query("select pg_sleep(0.2), 'other'")
    late.abort()
    same((await other)[0]?.rows, [["", "other"]])
  })
})

test("a signal cancels at any moment of a statement, and never the next one", async () => {
  await connected(async (connection) => {
    // The types of the parameters take a round trip, during which the server ignores a cancellation.
    for (let delay = 0; delay < 10; delay++) {
      const abort = new AbortController()
      const running = errorOf(
        connection.execute("select pg_sleep($1)", ["30"], { signal: abort.signal }),
      )
      if (delay > 0) {
        await pause(delay)
      } else {
        await Promise.resolve()
      }
      abort.abort()
      assert.ok(isCancelled(await running))
    }
    for (let turn = 0; turn < 40; turn++) {
      const abort = new AbortController()
      // Ends at about the time the cancellation arrives.
      const first = connection.query(`select pg_sleep(${turn / 4000})`, { signal: abort.signal })
      const ended = first.then(
        () => null,
        (error: unknown) => error,
      )
      const second = connection.query("select pg_sleep(0.005), 'second'")
      abort.abort()
      const error = await ended
      assert.ok(error === null || isCancelled(error), String(error))
      same((await second)[0]?.rows, [["", "second"]])
    }
  })
})

test("timeoutMs stops a statement and says so", async () => {
  await connected(async (connection) => {
    const started = Date.now()
    // The wait for its turn does not count.
    const first = connection.query("select pg_sleep(0.4)")
    const second = connection.query("select pg_sleep(0.1), 'in time'", { timeoutMs: 300 })
    const third = pgErrorOf(connection.query("select pg_sleep(30)", { timeoutMs: 200 }))
    await first
    same((await second)[0]?.rows, [["", "in time"]])
    const error = await third
    assert.equal(error.message, "canceling statement due to the time limit of 200 ms")
    assert.equal(isCancelled(error), true)
    assert.ok(Date.now() - started < 2000)
    same((await connection.query("select 1", { timeoutMs: 0 }))[0]?.rows, [["1"]])
  })
})

test("statementTimeoutMs has the server stop any statement", async () => {
  db.psql(`ALTER DATABASE ${db.name} SET statement_timeout = '7s'`)
  try {
    await withConnection(
      targetWith(),
      async (connection) => {
        assert.equal(await readValue(connection, "SHOW statement_timeout"), "200ms")
        const error = await pgErrorOf(connection.query("select pg_sleep(30)"))
        assert.equal(error.message, "canceling statement due to statement timeout")
        assert.equal(isCancelled(error), true)
        assert.equal(await readValue(connection, "select 'usable'"), "usable")
        assert.ok(connection.types.length > 0)
      },
      { statementTimeoutMs: 200 },
    )
    await connected(async (connection) => {
      assert.equal(await readValue(connection, "SHOW statement_timeout"), "7s")
    })
    await withConnection(
      targetWith(),
      async (connection) => {
        assert.equal(await readValue(connection, "SHOW statement_timeout"), "0")
      },
      { statementTimeoutMs: 0 },
    )
  } finally {
    db.psql(`ALTER DATABASE ${db.name} RESET statement_timeout`)
  }
})

test("a cancelled statement breaks its transaction until ROLLBACK", async () => {
  await connected(async (connection) => {
    await connection.query("BEGIN")
    const states: TransactionState[] = [connection.transactionState]
    await pgErrorOf(connection.query("select pg_sleep(30)", { timeoutMs: 100 }))
    states.push(connection.transactionState)
    await connection.query("ROLLBACK")
    states.push(connection.transactionState)
    same(states, ["in-transaction", "failed", "idle"])
  })
})

test("an encrypted session is cancelled through an encrypted connection", async () => {
  const { port: serverPort } = targetWith()
  const port = await listenWithTls(serverPort)
  for (const [sslMode, sslRootCert] of [
    ["prefer", null],
    ["verify-full", certificate("ca")],
  ] satisfies [SslMode, string | null][]) {
    const target = targetWith({ host: "localhost", port, sslMode, sslRootCert })
    await withConnection(target, async (connection) => {
      assert.equal(connection.server.encrypted, true)
      // This server only understands a client that starts with TLS.
      const abort = new AbortController()
      const running = connection.query("select pg_sleep(30)", { signal: abort.signal })
      await stopsWithin1s(running, () => abort.abort())
      assert.equal(await readValue(connection, "select 'usable'"), "usable")
    })
  }
})
