// Stopping statements, on the development server. `test/connection-native.int.test.ts` compiles
// this file and runs it again as a native executable.
import assert from "node:assert/strict"
import { test } from "node:test"
import {
  connectionErrorOf,
  connectionsTo,
  errorOf,
  pgErrorOf,
  readValue,
  same,
} from "../../test/helpers/connection.ts"
import { createTestDatabase } from "../../test/helpers/db.ts"
import { certificate, holdCancels, listenWithTls } from "../../test/helpers/servers.ts"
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

/** Starts a statement, stops it with `stop` once it had time to begin, and returns its error. */
async function stopped(running: Promise<unknown>, stop: () => void): Promise<PgError> {
  const cancelled = pgErrorOf(running)
  await pause(100)
  stop()
  const error = await cancelled
  assert.equal(error.code, "57014")
  assert.equal(isCancelled(error), true)
  return error
}

/**
 * Checks that `run` can take less than a second. A busy machine makes some tries slow, but not all
 * of them, while a cancellation that got slow is slow each time.
 */
async function takesUnder1s(run: () => Promise<void>): Promise<void> {
  const times: number[] = []
  while (times.length < 5) {
    const started = Date.now()
    await run()
    const elapsed = Date.now() - started
    if (elapsed < 1000) {
      return
    }
    times.push(elapsed)
  }
  assert.fail(`Every try took a second or more: ${times.join(", ")} ms`)
}

test("cancel stops pg_sleep(30) within a second, and the connection is usable afterwards", async () => {
  await connected(async (connection) => {
    let cancelling = Promise.resolve()
    const cancel = () => {
      cancelling = connection.cancel()
    }
    await takesUnder1s(async () => {
      const error = await stopped(connection.query("select pg_sleep(30)"), cancel)
      assert.equal(error.message, "canceling statement due to user request")
    })
    await cancelling
    assert.equal(connection.closed, false)
    assert.equal(await readValue(connection, "select 'usable'"), "usable")
    await takesUnder1s(async () => {
      await stopped(connection.execute("select pg_sleep($1)", ["30"]), cancel)
    })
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
    const next = readValue(connection, "select 'next'")
    // Together: a statement left alone would reject when the connection closes, and hide the
    // failure that closed it.
    const [, value] = await Promise.all([stopped(running, () => abort.abort()), next])
    assert.equal(value, "next")
    // Too late: that statement is over.
    const late = new AbortController()
    await connection.query("select 1", { signal: late.signal })
    const other = connection.query("select pg_sleep(0.2), 'other'")
    late.abort()
    same((await other)[0]?.rows, [["", "other"]])
  })
})

test("a cancellation that arrives after we gave up on it never stops the next statement", async () => {
  const cancels = await holdCancels(targetWith().port)
  const slow = targetWith({ host: "127.0.0.1", port: cancels.port, sslMode: "disable" })
  await connected(async (other) => {
    // The first statement waits for this lock, so it ends when the test wants.
    await other.query("select pg_advisory_lock(125)")
    await withConnection(slow, async (connection) => {
      const abort = new AbortController()
      const first = connectionErrorOf(
        connection.query("select pg_advisory_lock(125)", { signal: abort.signal }),
      )
      const next = connection.query("select pg_sleep(1), 'next'")
      const late = async () => {
        await pause(100)
        abort.abort()
        await cancels.held
        const error = await first
        assert.equal(error.problem, "timeout")
        assert.match(error.message, /could not be cancelled and may still be running/)
        await other.query("select pg_advisory_unlock(125)")
        // Without the wait for the cancellation, the next statement would be running by now.
        await pause(300)
        cancels.release()
      }
      const [results] = await Promise.all([next, late()])
      same(results[0]?.rows, [["", "next"]])
      assert.equal(connection.closed, false)
      assert.equal(await readValue(connection, "select 'usable'"), "usable")
    })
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
        () => true,
        (error: unknown) => isCancelled(error),
      )
      const second = connection.query("select pg_sleep(0.005), 'second'")
      abort.abort()
      const [endedWell, results] = await Promise.all([ended, second])
      assert.ok(endedWell)
      same(results[0]?.rows, [["", "second"]])
    }
  })
})

test("timeoutMs stops a statement and says so", async () => {
  await connected(async (connection) => {
    // The wait for its turn does not count.
    const first = connection.query("select pg_sleep(1.6)")
    const second = connection.query("select 'in time'", { timeoutMs: 1500 })
    const [, results] = await Promise.all([first, second])
    same(results[0]?.rows, [["in time"]])
    await takesUnder1s(async () => {
      const error = await pgErrorOf(connection.query("select pg_sleep(30)", { timeoutMs: 200 }))
      assert.equal(error.message, "canceling statement due to the time limit of 200 ms")
      assert.equal(isCancelled(error), true)
    })
    same((await connection.query("select 1", { timeoutMs: 0 }))[0]?.rows, [["1"]])
  })
})

test("statementTimeoutMs has the server stop any statement", async () => {
  db.psql(`ALTER DATABASE ${db.name} SET statement_timeout = '7s'`)
  try {
    await withConnection(
      targetWith(),
      async (connection) => {
        assert.equal(await readValue(connection, "SHOW statement_timeout"), "1s")
        const error = await pgErrorOf(connection.query("select pg_sleep(30)"))
        assert.equal(error.message, "canceling statement due to statement timeout")
        assert.equal(isCancelled(error), true)
        assert.equal(await readValue(connection, "select 'usable'"), "usable")
        assert.ok(connection.types.length > 0)
      },
      { statementTimeoutMs: 1000 },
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
      await stopped(running, () => abort.abort())
      assert.equal(await readValue(connection, "select 'usable'"), "usable")
    })
  }
})
