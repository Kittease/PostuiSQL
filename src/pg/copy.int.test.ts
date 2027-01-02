// COPY through the connection, on the development server. `test/connection-native.int.test.ts` runs
// this file again as a native executable.
import assert from "node:assert/strict"
import { test } from "node:test"
import {
  connectionErrorOf,
  connectionsTo,
  errorOf,
  patient,
  pgErrorOf,
  readValue,
  same,
} from "../../test/helpers/connection.ts"
import { createTestDatabase } from "../../test/helpers/db.ts"
import { usedMemory } from "../../test/helpers/memory.ts"
import { listenWithTls } from "../../test/helpers/servers.ts"
import type {
  Connection,
  ConnectionTarget,
  CopyOptions,
  CopyOut,
  CopyOutOptions,
} from "../core/connection.ts"
import { isCancelled, RefusedError } from "../core/errors.ts"
import type { Notice } from "../core/result.ts"
import { openConnection } from "./reconnect.ts"

const db = createTestDatabase()
const { targetWith, withConnection } = connectionsTo(db)

/** Opens two connections, since one cannot send the rows that it is reading. */
async function connected(
  use: (connection: Connection, other: Connection) => Promise<void>,
  target: ConnectionTarget = targetWith(),
): Promise<void> {
  await withConnection(target, (connection) =>
    withConnection(target, (other) => use(connection, other)),
  )
}

async function copyOut(
  connection: Connection,
  sql: string,
  options?: CopyOutOptions,
): Promise<CopyOut> {
  const copy = await connection.copyOut?.(sql, options)
  assert.ok(copy !== undefined)
  return copy
}

async function copyIn(
  connection: Connection,
  sql: string,
  data: AsyncIterable<Buffer>,
  options?: CopyOptions,
): Promise<number> {
  const rows = await connection.copyIn?.(sql, data, options)
  assert.ok(rows !== undefined)
  return rows
}

/** All the data, as a text. */
async function textOf(data: AsyncIterable<Buffer>): Promise<string> {
  const pieces: Buffer[] = []
  for await (const piece of data) {
    pieces.push(piece)
  }
  return Buffer.concat(pieces).toString("utf8")
}

/** Reads the data and forgets it. */
async function drain(data: AsyncIterable<Buffer>): Promise<void> {
  for await (const _piece of data) {
    // Nothing is kept.
  }
}

async function* pieces(...texts: string[]): AsyncGenerator<Buffer, void, undefined> {
  for (const text of texts) {
    yield Buffer.from(text, "utf8")
  }
}

/** The same bytes in pieces of `size`, which cut rows and characters anywhere. */
async function* cut(
  data: AsyncIterable<Buffer>,
  size: number,
): AsyncGenerator<Buffer, void, undefined> {
  for await (const piece of data) {
    for (let at = 0; at < piece.length; at += size) {
      yield piece.subarray(at, at + size)
    }
  }
}

/** The number of rows and a checksum of their text, as the tests of the seed compute them. */
function checksum(rows: string): string {
  return db.psql(`SELECT count(*), sum(hashtextextended(t::text, 0)) FROM ${rows} AS t`)
}

async function assertUsable(connection: Connection): Promise<void> {
  assert.equal(connection.transactionState, "idle")
  assert.equal(await readValue(connection, "SELECT 'usable'"), "usable")
}

db.psql(`
  CREATE TABLE hard (id int, t text, b bytea, words text[], j jsonb);
  INSERT INTO hard VALUES
    (1, NULL, NULL, NULL, NULL),
    (2, '', '', '{}', '{}'),
    (3, 'a "quoted", ''text''', '\\x00ff0a5c', '{"a,b","c\\"d",NULL,""}', '{"a": "b\\"c\\n"}'),
    (4, E'two\\nlines\\r\\nand\\ttab', '\\x0d0a', ARRAY[E'x\\ny'], '[1, null, "é"]'),
    (5, E'\\\\N', '\\x5c4e', ARRAY[E'\\\\N'], '"\\\\N"'),
    (6, E'\\\\.', '\\x2e', ARRAY['NULL'], 'null'),
    (7, E'\\\\.\\n', NULL, '{{a,b},{c,d}}', '{"deep": [{"x": []}]}'),
    (8, '日本 😀', '\\x', ARRAY['😀'], '{"😀": "é"}')`)

test("a table out and in again has the same rows, in text and in CSV", async () => {
  const tables = ["hard", "customers", "products", "orders", '"Odd Names"', "type_samples"]
  await connected(async (from, to) => {
    for (const table of tables) {
      const before = checksum(table)
      for (const format of ["text", "csv", "csv, HEADER"]) {
        db.psql(`DROP TABLE IF EXISTS copied; CREATE TABLE copied AS TABLE ${table} WITH NO DATA`)
        const copy = await copyOut(from, `COPY (TABLE ${table}) TO STDOUT (FORMAT ${format})`)
        const sql = `COPY copied FROM STDIN (FORMAT ${format})`
        // An odd size cuts rows, characters and escapes.
        const rows = await copyIn(to, sql, cut(copy, 977))
        assert.equal(checksum("copied"), before, `${table} in ${format}`)
        assert.equal(rows, Number(before.split("|")[0]))
        assert.equal(copy.rowCount, rows)
      }
    }
    await assertUsable(from)
    await assertUsable(to)
  })
})

test("the data is what the server wrote, whole rows in each piece", async () => {
  await connected(async (connection) => {
    const sql = "COPY (SELECT i, NULL, 'é' FROM generate_series(1, 2) i) TO STDOUT"
    assert.equal(await textOf(await copyOut(connection, sql)), "1\t\\N\té\n2\t\\N\té\n")
    assert.equal(await textOf(await copyOut(connection, "COPY (SELECT 1 LIMIT 0) TO STDOUT")), "")
    const many = await copyOut(
      connection,
      "COPY (SELECT repeat('x', i % 90) FROM generate_series(1, 50000) i) TO STDOUT",
    )
    let count = 0
    for await (const piece of many) {
      assert.equal(piece.toString("latin1", piece.length - 1), "\n")
      count++
    }
    assert.ok(count > 1, `${count} piece`)
    assert.equal(many.rowCount, 50_000)
    assert.equal(await copyIn(connection, "COPY hard FROM STDIN", pieces()), 0)
    await assertUsable(connection)
  })
})

test("a copy tells the columns of a query, which nobody changes before its end", async () => {
  db.psql("CREATE TABLE described AS SELECT i AS id, 'é' AS name FROM generate_series(1, 50000) i")
  await connected(async (connection, other) => {
    // 300 MB, more than the sockets on the way hold: the copy lasts as long as nobody reads it.
    const describe = "SELECT id, name, repeat('x', 6000) AS wide FROM described"
    const copy = await copyOut(connection, `COPY (${describe}) TO STDOUT`, { describe })
    const [described] = await other.query(`${describe} LIMIT 0`)
    same(copy.fields, described?.fields ?? [])
    assert.equal(copy.fields.map(({ name }) => name).join(), "id,name,wide")
    assert.equal(connection.transactionState, "idle")
    const alter = "SET lock_timeout = '50ms'; ALTER TABLE described DROP COLUMN name"
    assert.equal((await pgErrorOf(other.query(alter))).code, "55P03")
    await drain(copy)
    assert.equal(copy.rowCount, 50_000)
    await other.query(alter)

    // What is described is refused first, and nothing is copied.
    const gone = await pgErrorOf(copyOut(connection, `COPY (${describe}) TO STDOUT`, { describe }))
    assert.equal(gone.code, "42703")
    same((await copyOut(connection, "COPY hard TO STDOUT")).fields, [])
  })
})

test("a million rows go out and in again in bounded memory", async () => {
  db.psql("CREATE TABLE events_copied AS TABLE audit.events WITH NO DATA")
  const before = usedMemory()
  let most = before
  let bytes = 0
  let pieces = 0
  async function* watched(data: AsyncIterable<Buffer>): AsyncGenerator<Buffer, void, undefined> {
    for await (const piece of data) {
      bytes += piece.length
      if (pieces % 20 === 0) {
        most = Math.max(most, usedMemory())
      }
      pieces++
      yield piece
    }
    most = Math.max(most, usedMemory())
  }
  await connected(async (from, to) => {
    const copy = await copyOut(from, "COPY audit.events TO STDOUT")
    const rows = await copyIn(to, "COPY events_copied FROM STDIN", watched(copy))
    assert.equal(rows, 1_000_000)
    assert.equal(copy.rowCount, 1_000_000)
  })
  assert.equal(checksum("events_copied"), checksum("audit.events"))
  const grown = most - before
  const size = bytes / 1024 / 1024
  console.log(`# ${size.toFixed(0)} MB copied out and in, ${grown.toFixed(0)} MB of memory more`)
  assert.ok(grown < 40, `${grown} MB more for ${size} MB of data`)
})

/**
 * Waits until a server that copies stops sending because nobody reads, and returns how many bytes it
 * has sent then.
 *
 * The number depends on the buffers of the system, so it proves nothing. What proves that the server
 * waits is that the number stays the same while this program is free to read. Seen once,
 * `ClientWrite` does not: the server also waits for a moment for a client that reads slowly, or while
 * `psql` keeps this program busy.
 */
async function stoppedAt(pid: string): Promise<number> {
  const sql = `SELECT wait_event = 'ClientWrite', bytes_processed
    FROM pg_stat_progress_copy JOIN pg_stat_activity USING (pid) WHERE pid = ${pid}`
  const limit = Date.now() + 60_000
  let last = ""
  for (let unchanged = 0; unchanged < 5; ) {
    const now = db.psql(sql)
    assert.notEqual(now, "", `The server sent everything to a client that does not read: ${last}`)
    assert.ok(Date.now() < limit, `The server never stopped: ${now}`)
    unchanged = now === last && now.startsWith("t|") ? unchanged + 1 : 0
    last = now
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 50)
    })
  }
  return Number(last.slice(2))
}

test("a server whose data nobody reads waits, and goes on afterwards, with TLS too", async () => {
  // 1 GB in numbered rows of 200 bytes. The server can only send it whole to a client that reads: the
  // sockets on the way, at most six, hold some MB each, and 32 MB where Linux gives the most.
  const sql = "COPY (SELECT lpad(generate_series(1, 5000000)::text, 199, '0')) TO STDOUT"
  const port = await listenWithTls(targetWith().port)
  for (const target of [targetWith(), targetWith({ port, sslMode: "require" })]) {
    await connected(async (connection) => {
      assert.equal(connection.server.encrypted, target.sslMode === "require")
      const pid = await readValue(connection, "SELECT pg_backend_pid()")
      let sent = 0
      let bytes = 0
      for await (const piece of await copyOut(connection, sql)) {
        if (bytes === 0) {
          sent = await stoppedAt(pid ?? "")
          console.log(`# the server stopped after ${(sent / 1_000_000).toFixed(1)} MB`)
        }
        assert.equal(Number(piece.toString("latin1", 0, 199)), bytes / 200 + 1)
        bytes += piece.length
        // What comes after the bytes sent so far was not sent yet: the server went on.
        if (bytes > sent * 2) {
          break
        }
      }
      assert.ok(bytes > sent * 2, `${bytes} bytes read, ${sent} sent before`)
      await assertUsable(connection)
    }, target)
  }
})

/** More rows than a test ever reads. After FROM, the server would store them all before the first. */
const endless = "COPY (SELECT generate_series(1, 2000000000)) TO STDOUT"

test("COPY TO stops in every way, and the connection goes on", async () => {
  await connected(async (connection) => {
    // By a signal, while the data is read.
    const abort = new AbortController()
    const signalled = await copyOut(connection, endless, { signal: abort.signal })
    const error = await pgErrorOf(
      (async () => {
        for await (const _piece of signalled) {
          abort.abort()
        }
      })(),
    )
    assert.equal(isCancelled(error), true)
    assert.equal(signalled.rowCount, null)
    await assertUsable(connection)

    // By leaving the loop.
    let taken = 0
    for await (const piece of await copyOut(connection, endless)) {
      taken += piece.length
      break
    }
    assert.ok(taken > 0)
    await assertUsable(connection)

    // By a limit of time, and by `cancel`, while nobody reads: the server waits for us then.
    const limited = await copyOut(connection, endless, { timeoutMs: 200 })
    await assertUsable(connection)
    assert.match((await pgErrorOf(drain(limited))).message, /time limit of 200 ms/)
    const cancelled = await copyOut(connection, endless)
    await connection.cancel()
    assert.equal(isCancelled(await errorOf(drain(cancelled))), true)
    await assertUsable(connection)

    // By closing it, which can be repeated.
    const closed = await copyOut(connection, endless)
    await closed.close()
    await closed.close()
    await assertUsable(connection)

    // Before it starts.
    const late = new AbortController()
    late.abort()
    const refused = copyOut(connection, endless, { signal: late.signal })
    assert.equal(isCancelled(await errorOf(refused)), true)
    const slow = copyOut(connection, "COPY (SELECT pg_sleep(1000)) TO STDOUT", { timeoutMs: 100 })
    const nothing = await pgErrorOf(slow.then(drain))
    assert.match(nothing.message, /time limit of 100 ms/)
    await assertUsable(connection)
  })
})

test("COPY FROM stops in every way, adds nothing, and the connection goes on", async () => {
  db.psql("CREATE TABLE numbers (n int)")
  const sql = "COPY numbers FROM STDIN"
  let ended = 0
  /** Rows without end. Calls `reached` once some of them are sent. */
  async function* rows(reached: () => void): AsyncGenerator<Buffer, void, undefined> {
    const piece = Buffer.from("1\n".repeat(10_000), "utf8")
    try {
      for (let count = 0; ; count++) {
        if (count === 50) {
          reached()
        }
        yield piece
      }
    } finally {
      ended++
    }
  }
  /** One row, then nothing more ever. */
  async function* stuck(reached: () => void): AsyncGenerator<Buffer, void, undefined> {
    yield Buffer.from("1\n", "utf8")
    reached()
    await new Promise<void>(() => {})
  }
  await connected(async (connection, other) => {
    for (const data of [rows, stuck]) {
      const abort = new AbortController()
      const signalled = copyIn(
        connection,
        sql,
        data(() => abort.abort()),
        { signal: abort.signal },
      )
      const error = await pgErrorOf(signalled)
      assert.equal(isCancelled(error), true)
      assert.match(error.message, /COPY from stdin failed: The copy was cancelled\./)
      await assertUsable(connection)

      let cancelling = Promise.resolve()
      const cancelled = copyIn(
        connection,
        sql,
        data(() => {
          cancelling = connection.cancel()
        }),
      )
      assert.equal(isCancelled(await errorOf(cancelled)), true)
      await cancelling
      const limited = copyIn(
        connection,
        sql,
        data(() => {}),
        { timeoutMs: 100 },
      )
      assert.match((await pgErrorOf(limited)).message, /time limit of 100 ms/)
      await assertUsable(connection)
    }
    assert.equal(ended, 3)

    // While the server waits for a lock, before it takes data and in the middle of it.
    await other.query("BEGIN; LOCK TABLE numbers")
    let asked = false
    async function* one(): AsyncGenerator<Buffer, void, undefined> {
      asked = true
      yield Buffer.from("1\n", "utf8")
    }
    const locked = copyIn(connection, sql, one(), { timeoutMs: 100 })
    assert.match((await pgErrorOf(locked)).message, /time limit/)
    assert.equal(asked, false)
    await other.query("ROLLBACK")
    db.psql(`
      CREATE TABLE slow (n int);
      CREATE FUNCTION wait() RETURNS trigger LANGUAGE plpgsql AS
        'BEGIN PERFORM pg_sleep(1000); RETURN NEW; END';
      CREATE TRIGGER wait BEFORE INSERT ON slow FOR EACH ROW EXECUTE FUNCTION wait()`)
    const sleeping = copyIn(connection, "COPY slow FROM STDIN", one(), { timeoutMs: 100 })
    assert.match((await pgErrorOf(sleeping)).message, /time limit/)
    await assertUsable(connection)
  })
  assert.equal(db.psql("SELECT (SELECT count(*) FROM numbers), (SELECT count(*) FROM slow)"), "0|0")
})

test("an error in the data keeps its line and column, and adds nothing", async () => {
  db.psql("CREATE TABLE typed (id int PRIMARY KEY, day date CHECK (day > '2000-01-01'))")
  let ended = false
  /** A wrong third line, then rows without end: the copy has to stop asking. */
  async function* wrong(): AsyncGenerator<Buffer, void, undefined> {
    try {
      yield Buffer.from("1\t2026-01-01\n2\t2026-01-02\n3\tsoon\n", "utf8")
      for (let id = 4; ; id++) {
        yield Buffer.from(`${id}\t2026-01-01\n`, "utf8")
      }
    } finally {
      ended = true
    }
  }
  await connected(async (connection) => {
    const sql = "COPY typed FROM STDIN"
    const error = await pgErrorOf(copyIn(connection, sql, wrong()))
    assert.equal(error.code, "22007")
    assert.match(error.message, /invalid input syntax for type date: "soon"/)
    assert.equal(error.where, 'COPY typed, line 3, column day: "soon"')
    await assertUsable(connection)
    assert.equal(ended, true)

    const csv = "COPY typed FROM STDIN (FORMAT csv, HEADER)"
    const header = "id,day\n1,2026-01-01\n"
    const short = await pgErrorOf(copyIn(connection, csv, pieces(header, "2\n")))
    assert.equal(short.code, "22P04")
    assert.equal(short.where, 'COPY typed, line 3: "2"')
    const twice = await pgErrorOf(copyIn(connection, csv, pieces(header, "1,2026-01-02\n")))
    same([twice.code, twice.constraint, twice.where], ["23505", "typed_pkey", "COPY typed, line 3"])
    const early = await pgErrorOf(copyIn(connection, csv, pieces(header, "2,1999-01-01\n")))
    same([early.code, early.constraint], ["23514", "typed_day_check"])
    const unknown = await pgErrorOf(copyIn(connection, "COPY nope FROM STDIN", pieces("1\n")))
    same([unknown.code, unknown.message], ["42P01", 'relation "nope" does not exist'])
    await assertUsable(connection)

    // An error of ours, in what gives the data.
    async function* broken(): AsyncGenerator<Buffer, void, undefined> {
      yield Buffer.from("1\t2026-01-01\n", "utf8")
      throw new Error("The disk is gone.")
    }
    const ours = await errorOf(copyIn(connection, sql, broken()))
    assert.ok(ours instanceof Error)
    assert.equal(ours.message, "The disk is gone.")
    await assertUsable(connection)
  })
  assert.equal(db.psql("SELECT count(*) FROM typed"), "0")
})

test("an error in the middle of COPY TO is thrown where the data is read", async () => {
  await connected(async (connection) => {
    const rows = "SELECT 1 / (300000 - i) FROM generate_series(1, 1000000) i"
    const copy = await copyOut(connection, `COPY (${rows}) TO STDOUT`)
    assert.equal((await pgErrorOf(drain(copy))).code, "22012")
    await assertUsable(connection)
    const missing = await pgErrorOf(copyOut(connection, "COPY nope TO STDOUT"))
    assert.equal(missing.code, "42P01")
    // Nobody reads this one: the next statement must not wait for it.
    const unread = await copyOut(
      connection,
      `COPY (SELECT 1 / (2 - i) FROM (VALUES (1), (2)) v(i)) TO STDOUT`,
    )
    await assertUsable(connection)
    await unread.close()
  })
})

test("a session that can only read copies out, and refuses the other ways", async () => {
  const before = checksum("newsletter_signups")
  await withConnection(targetWith({ readOnly: true }), async (connection) => {
    const copy = await copyOut(connection, "COPY newsletter_signups TO STDOUT")
    assert.equal(connection.transactionState, "idle")
    assert.equal((await textOf(copy)).split("\n").length, 101)
    await assertUsable(connection)

    const into = "COPY newsletter_signups FROM STDIN"
    const refused = await pgErrorOf(copyIn(connection, into, pieces("a\n")))
    assert.equal(refused.code, "25006")
    const writes = "COPY (DELETE FROM newsletter_signups RETURNING *) TO STDOUT"
    assert.equal((await pgErrorOf(copyOut(connection, writes))).code, "25006")
    const program = "COPY newsletter_signups TO PROGRAM 'cat > /dev/null'"
    const file = "COPY newsletter_signups TO '/tmp/postuisql-never'"
    for (const sql of [program, file]) {
      for (const attempt of [
        connection.query(sql),
        connection.query(`SELECT 1; ${sql}`),
        connection.execute(sql, []),
        connection.openPortal(sql, []),
      ]) {
        const error = await errorOf(attempt)
        assert.ok(error instanceof RefusedError, String(error))
        assert.match(error.message, /^COPY to a file or a program of the server is refused here/)
      }
    }
    // The server itself refuses to write in the database from a file or a program.
    const from = await pgErrorOf(connection.query("COPY newsletter_signups FROM PROGRAM 'echo a'"))
    assert.equal(from.code, "25006")

    // Stopped in the middle, no transaction of ours stays open.
    for await (const _piece of await copyOut(connection, endless)) {
      break
    }
    await assertUsable(connection)
  })
  await connected(async (connection) => {
    const program = "COPY newsletter_signups TO PROGRAM 'cat > /dev/null'"
    const inside = connection.transaction((transaction) => transaction.query(program), {
      readOnly: true,
    })
    assert.ok((await errorOf(inside)) instanceof RefusedError)
    // One that can write may also do this.
    assert.equal((await connection.query(program))[0]?.command, "COPY 100")
  })
  assert.equal(checksum("newsletter_signups"), before)
})

test("what is not text or CSV through the connection is refused", async () => {
  await connected(async (connection) => {
    const refusal = async (promise: Promise<unknown>) => {
      const error = await errorOf(promise)
      assert.ok(error instanceof RefusedError, String(error))
      await assertUsable(connection)
      return error.message
    }
    const binary = /binary format of COPY is not supported/
    const binaryOut = "COPY (SELECT generate_series(1, 2000000000)) TO STDOUT (FORMAT binary)"
    assert.match(await refusal(copyOut(connection, binaryOut)), binary)
    const binaryIn = "COPY hard FROM STDIN (FORMAT binary)"
    assert.match(await refusal(copyIn(connection, binaryIn, pieces("a"))), binary)
    for (const sql of ["SELECT 1", "COPY hard TO '/tmp/a'", "COPY hard FROM STDIN", ""]) {
      assert.match(await refusal(copyOut(connection, sql)), /Write COPY \.\.\. TO STDOUT/)
    }
    for (const sql of ["DELETE FROM hard", "COPY hard FROM '/tmp/a'", "COPY hard TO STDOUT"]) {
      assert.match(
        await refusal(copyIn(connection, sql, pieces("a"))),
        /Write COPY \.\.\. FROM STDIN/,
      )
    }
    const two = await pgErrorOf(copyOut(connection, "COPY hard TO STDOUT; DELETE FROM hard"))
    assert.equal(two.code, "42601")
  })
})

test("copies take their turn, and belong to the transaction they are in", async () => {
  db.psql("CREATE TABLE letters (a text)")
  await connected(async (connection) => {
    // The statement made meanwhile waits for the end of the copy.
    const copy = await copyOut(connection, "COPY (SELECT 1) TO STDOUT")
    const order: string[] = []
    const next = readValue(connection, "SELECT 'next'").then(() => order.push("next"))
    order.push((await textOf(copy)).trim())
    await next
    same(order, ["1", "next"])

    const into = "COPY letters FROM STDIN"
    const undone = connection.transaction(async (transaction) => {
      assert.equal(await transaction.copyIn?.(into, pieces("a\nb\n")), 2)
      throw new Error("Undo it.")
    })
    assert.match(String(await errorOf(undone)), /Undo it/)
    assert.equal(db.psql("SELECT count(*) FROM letters"), "0")

    await connection.transaction(async (transaction) => {
      await transaction.copyIn?.(into, pieces("a\nb\n"))
      const inside = await transaction.copyOut?.("COPY letters TO STDOUT")
      assert.ok(inside !== undefined)
      assert.equal(await textOf(inside), "a\nb\n")
    })
    assert.equal(db.psql("SELECT count(*) FROM letters"), "2")

    // One that is left open is closed, which breaks the transaction: nothing is kept in silence.
    const left = connection.transaction(async (transaction) => {
      await transaction.copyIn?.(into, pieces("c\n"))
      await transaction.copyOut?.(endless)
    })
    await pgErrorOf(left)
    assert.equal(db.psql("SELECT count(*) FROM letters"), "2")
    await assertUsable(connection)
  })
})

test("what the server says during a copy is told as it comes", async () => {
  db.psql(`
    CREATE TABLE told (n int);
    CREATE FUNCTION tell() RETURNS trigger LANGUAGE plpgsql AS
      'BEGIN RAISE NOTICE ''row %'', NEW.n; RETURN NEW; END';
    CREATE TRIGGER tell BEFORE INSERT ON told FOR EACH ROW EXECUTE FUNCTION tell()`)
  await connected(async (connection) => {
    const told: string[] = []
    const onNotice = (notice: Notice) => {
      told.push(notice.message)
    }
    await copyIn(connection, "COPY told FROM STDIN", pieces("1\n2\n"), { onNotice })
    same(told, ["row 1", "row 2"])
  })
})

test("a connection that drops in the middle fails the copy, and the next one connects again", async () => {
  const target = targetWith()
  const connection = await openConnection(target, target.user, patient)
  try {
    const pid = await readValue(connection, "SELECT pg_backend_pid()")
    const copy = await copyOut(connection, endless)
    assert.equal(db.psql(`SELECT pg_terminate_backend(${pid}, 0)`), "t")
    await connectionErrorOf(drain(copy))
    const again = await copyOut(connection, "COPY (SELECT 1) TO STDOUT")
    assert.equal(await textOf(again), "1\n")
    assert.equal(await copyIn(connection, "COPY letters FROM STDIN", pieces("z\n")), 1)
  } finally {
    await connection.close()
  }
})
