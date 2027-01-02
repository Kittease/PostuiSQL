// What is sent for a plan that changes a table, in which order, and what is said when it stops. The
// integration tests, here and in the folders of the engines, run plans on real servers.
import assert from "node:assert/strict"
import { beforeEach, describe, test } from "node:test"
import type { ConnectionTarget } from "../core/connection.ts"
import { ConnectionError, isCancelled, PgError, RefusedError } from "../core/errors.ts"
import { createShopDatabase, FakeConnection } from "../core/fakes/index.ts"
import type { Row } from "../core/result.ts"
import type { StructureFailure, StructurePlan, StructureResult } from "../core/structure.ts"
import { changeStructure } from "./structure.ts"

const target: ConnectionTarget = {
  host: "localhost",
  port: 5432,
  database: "shop",
  user: "ada",
  sslMode: "prefer",
  sslRootCert: null,
  readOnly: false,
}

/** A connection where a test can do something just before a text is sent. */
class WatchedConnection extends FakeConnection {
  readonly before = new Map<string, () => void>()

  override perform<T>(
    sql: string | null,
    signal: AbortSignal | undefined,
    work: () => T,
  ): Promise<T> {
    this.before.get(sql ?? "")?.()
    return super.perform(sql, signal, work)
  }
}

const first = "ALTER TABLE orders ADD COLUMN a int"
const second = "ALTER TABLE orders ADD COLUMN b int"
const settings = "SET lock_timeout = 5"
const check = "TABLE broken_rows"
const definition = "SHOW CREATE TABLE orders"

/** Two statements that change something, in a transaction, between a setting and its end. */
function planWith(changes: Partial<StructurePlan> = {}): StructurePlan {
  return {
    before: ["SET a = 1", "SET b = 1"],
    statements: [
      { sql: settings, changes: false },
      { sql: first, changes: true },
      { sql: second, changes: true },
    ],
    check: null,
    after: ["SET b = 0", "SET a = 0"],
    transaction: true,
    unchanged: null,
    losses: [],
    warnings: [],
    ...changes,
  }
}

let connection: WatchedConnection

beforeEach(() => {
  connection = connectTo(target)
})

function connectTo(to: ConnectionTarget): WatchedConnection {
  const made = new WatchedConnection(createShopDatabase(), to)
  made.database.respond("SELECT 1", { rows: [["1"]] })
  made.database.respond(first, { command: "ALTER TABLE" })
  made.database.respond(second, { command: "ALTER TABLE" })
  return made
}

/** What was sent, without the request that waits for its turn. */
function sent(): readonly string[] {
  return connection.statements.filter((sql) => sql !== "SELECT 1")
}

/** Runs a plan that must fail. The settings must be put back, and the connection must still work. */
async function failureOf(
  plan: StructurePlan,
  signal: AbortSignal | undefined = undefined,
): Promise<StructureFailure> {
  const result = await changeStructure(connection, plan, { signal })
  return failed(result, plan)
}

function failed(result: StructureResult, plan: StructurePlan): StructureFailure {
  if (result.ok) {
    throw new Error("The table was changed.")
  }
  assert.deepEqual(sent().slice(-plan.after.length), plan.after)
  assert.equal(connection.transactionState, "idle")
  return result
}

/** Waits for the connection to be lost in the middle of a plan, and gives what is said. */
async function messageOfLoss(plan: StructurePlan): Promise<string> {
  let message = ""
  await assert.rejects(changeStructure(connection, plan), (error) => {
    assert.ok(error instanceof ConnectionError)
    assert.equal(error.problem, "lost")
    message = error.message
    return true
  })
  return message
}

const refusal = new PgError({
  severity: "ERROR",
  code: "42701",
  message: 'column "b" already exists',
})

describe("a plan", () => {
  test("runs in a transaction, between its settings", async () => {
    const result = await changeStructure(connection, planWith())
    assert.deepEqual(result, { ok: true, warning: null })
    assert.deepEqual(sent(), [
      ...["SET a = 1", "SET b = 1"],
      ...["BEGIN", settings, first, second, "COMMIT"],
      ...["SET b = 0", "SET a = 0"],
    ])
  })

  test("runs without a transaction when it says so", async () => {
    const result = await changeStructure(connection, planWith({ transaction: false }))
    assert.deepEqual(result, { ok: true, warning: null })
    assert.deepEqual(sent(), [
      ...["SET a = 1", "SET b = 1"],
      ...[settings, first, second],
      ...["SET b = 0", "SET a = 0"],
    ])
  })

  test("never sends two statements as one", async () => {
    const hidden = `${first}; DROP TABLE orders`
    const plan = planWith({ statements: [{ sql: hidden, changes: true }] })
    const { message, kept } = await failureOf(plan)
    assert.match(message, /multiple commands/)
    assert.equal(kept, 0)
  })

  test("waits for the transaction that we opened to read", async () => {
    let end = () => {}
    const reading = connection.transaction(
      () =>
        new Promise<void>((resolve) => {
          end = resolve
        }),
      { readOnly: true },
    )
    const changing = changeStructure(connection, planWith())
    while (connection.transactionState === "idle") {
      await new Promise(setImmediate)
    }
    end()
    await reading
    assert.equal((await changing).ok, true)
  })
})

describe("what stays after a failure", () => {
  test("is nothing in a transaction", async () => {
    connection.database.failOn(second, refusal)
    assert.deepEqual(await failureOf(planWith()), {
      ok: false,
      message: 'column "b" already exists. Nothing was changed.',
      statement: 2,
      kept: 0,
      error: refusal,
    })
    assert.ok(sent().includes("ROLLBACK"))
  })

  test("is what had run without one", async () => {
    connection.database.failOn(second, refusal)
    assert.deepEqual(await failureOf(planWith({ transaction: false })), {
      ok: false,
      message: 'column "b" already exists. 1 statement of 2 had run, and what it changed stays.',
      statement: 2,
      kept: 1,
      error: refusal,
    })
  })

  test("is counted when several had run", async () => {
    connection.database.failOn("third", refusal)
    const statements = [first, second, "ALTER TABLE third"].map((sql) => ({ sql, changes: true }))
    const { message, kept } = await failureOf(planWith({ transaction: false, statements }))
    assert.equal(kept, 2)
    assert.match(message, / 2 statements of 3 had run, and what they changed stays\.$/)
  })

  test("is nothing when a setting or the commit is refused", async () => {
    connection.database.failOn("SET b = 1", refusal)
    const early = await failureOf(planWith({ transaction: false }))
    assert.deepEqual([early.statement, early.kept, early.error], [null, 0, refusal])
    assert.ok(!sent().includes(first))

    connection = connectTo(target)
    connection.database.failOn(first, refusal)
    const { statement, kept } = await failureOf(planWith({ transaction: false }))
    assert.deepEqual([statement, kept], [1, 0])

    connection = connectTo(target)
    connection.before.set("COMMIT", () => connection.failNext(refusal))
    const late = await failureOf(planWith())
    assert.deepEqual([late.statement, late.kept, late.error], [null, 0, refusal])
    assert.match(late.message, / Nothing was changed\.$/)
  })
})

describe("a table that another session uses", () => {
  const waited = new PgError({
    severity: "ERROR",
    code: "55P03",
    message: "canceling statement due to lock timeout",
  })
  const inUse = "public.orders is used by another session."

  test("is named by the plan, which says to try again", async () => {
    connection.database.failOn(first, waited)
    assert.deepEqual(await failureOf(planWith({ inUse })), {
      ok: false,
      message: `${inUse} Nothing was changed: try again later.`,
      statement: 1,
      kept: 0,
      error: waited,
    })
  })

  test("does not hide what stays without a transaction", async () => {
    connection.database.failOn(second, waited)
    const { message } = await failureOf(planWith({ transaction: false, inUse }))
    assert.equal(message, `${inUse} 1 statement of 2 had run, and what it changed stays.`)
  })

  test("is what the server says when the plan has no sentence, and for no other error", async () => {
    connection.database.failOn(first, waited)
    const { message } = await failureOf(planWith({ inUse: null }))
    assert.equal(message, "canceling statement due to lock timeout. Nothing was changed.")

    connection = connectTo(target)
    connection.database.failOn(first, refusal)
    const other = await failureOf(planWith({ inUse }))
    assert.equal(other.message, 'column "b" already exists. Nothing was changed.')
  })
})

describe("a cancel", () => {
  const cancelAt = (sql: string): AbortSignal => {
    const controller = new AbortController()
    connection.before.set(sql, () => controller.abort())
    return controller.signal
  }

  test("undoes a transaction, and puts the settings back", async () => {
    for (const sql of ["SET b = 1", "BEGIN", first, second]) {
      connection = connectTo(target)
      const plan = planWith()
      const signal = cancelAt(sql)
      await assert.rejects(changeStructure(connection, plan, { signal }), isCancelled, sql)
      assert.deepEqual(sent().slice(-2), plan.after)
      assert.ok(!sent().includes("COMMIT"))
      assert.equal(connection.transactionState, "idle")
    }
  })

  test("says what stays without a transaction", async () => {
    const plan = planWith({ transaction: false })
    assert.deepEqual(await failureOf(plan, cancelAt(second)), {
      ok: false,
      message: "Cancelled. 1 statement of 2 had run, and what it changed stays.",
      statement: 2,
      kept: 1,
      error: null,
    })
    connection = connectTo(target)
    const signal = cancelAt(first)
    await assert.rejects(changeStructure(connection, plan, { signal }), isCancelled)
    assert.deepEqual(sent().slice(-2), plan.after)
  })

  test("comes too late once the commit is sent", async () => {
    const result = await changeStructure(connection, planWith(), { signal: cancelAt("COMMIT") })
    assert.equal(result.ok, true)
  })

  test("sends nothing when it comes first", async () => {
    const signal = AbortSignal.abort()
    await assert.rejects(changeStructure(connection, planWith(), { signal }), isCancelled)
    assert.deepEqual(sent(), [])
  })
})

describe("the settings", () => {
  test("that cannot be put back are told, and the others are put back", async () => {
    const warning =
      'The settings of the session could not be put back: column "b" already exists. Connect again before you go on.'
    connection.database.failOn("SET b = 0", refusal)
    assert.deepEqual(await changeStructure(connection, planWith()), { ok: true, warning })
    assert.equal(sent().at(-1), "SET a = 0")

    connection.database.failOn(second, refusal)
    const { message } = await failureOf(planWith())
    assert.equal(message, `column "b" already exists. Nothing was changed. ${warning}`)

    const controller = new AbortController()
    connection.before.set(first, () => controller.abort())
    const cancelled = await failureOf(planWith(), controller.signal)
    assert.equal(cancelled.message, `Cancelled. Nothing was changed. ${warning}`)
  })

  test("went with a session that is lost", async () => {
    connection.before.set("SET b = 0", () => connection.drop())
    assert.deepEqual(await changeStructure(connection, planWith()), { ok: true, warning: null })
  })

  test("are put back once the statement that could not be stopped is over", async () => {
    connection.before.set(first, () =>
      connection.failNext(new ConnectionError("unreachable", "The server could not be asked")),
    )
    await assert.rejects(changeStructure(connection, planWith({ transaction: false })), {
      problem: "unreachable",
      message:
        "The server could not be asked. The table may still be changed: read its structure again before you try again.",
    })
    await connection.query("SELECT 1")
    assert.deepEqual(sent().slice(-2), ["SET b = 0", "SET a = 0"])
  })
})

describe("the rows that `check` gives", () => {
  const broken: Row = ["orders", "7"]

  /** Gives rows before the first statement, and others after it. */
  const answer = (before: readonly Row[], after: readonly Row[]) => {
    connection.database.respond(check, { rows: before })
    connection.before.set(first, () => connection.database.respond(check, { rows: after }))
  }

  test("undo the plan, and are counted", async () => {
    answer([], [broken, ["orders", "8"], ["orders", null]])
    assert.deepEqual(await failureOf(planWith({ check })), {
      ok: false,
      message: "3 rows break a constraint. Nothing was changed.",
      statement: null,
      kept: 0,
      error: null,
    })
    assert.ok(sent().includes("ROLLBACK") && !sent().includes("COMMIT"))
  })

  test("do not count when they were there before", async () => {
    answer([broken, ["orders", "8"]], [["orders", "8"], broken])
    assert.equal((await changeStructure(connection, planWith({ check }))).ok, true)

    connection = connectTo(target)
    answer([broken], [broken, broken])
    const { message } = await failureOf(planWith({ check }))
    assert.equal(message, "1 row breaks a constraint. Nothing was changed.")
  })

  test("do not hide what stays without a transaction", async () => {
    answer([], [broken])
    const { message, kept } = await failureOf(planWith({ check, transaction: false }))
    assert.equal(kept, 2)
    assert.match(message, /^1 row breaks a constraint\. 2 statements of 2 had run/)
  })
})

describe("a definition that must be unchanged", () => {
  const unchanged = { sql: definition, text: "CREATE TABLE orders (id int)" }

  test("lets the plan run when it is the same", async () => {
    // As `SHOW CREATE TABLE` answers: the name, then the text.
    connection.database.respond(definition, { rows: [["orders", unchanged.text]] })
    assert.equal((await changeStructure(connection, planWith({ unchanged }))).ok, true)
  })

  test("stops everything when it is another one, or gone", async () => {
    for (const transaction of [true, false]) {
      for (const rows of [[["orders", "CREATE TABLE orders (id bigint)"]], []]) {
        connection = connectTo(target)
        connection.database.respond(definition, { rows })
        assert.deepEqual(await failureOf(planWith({ unchanged, transaction })), {
          ok: false,
          message:
            "The table was changed by someone else since it was read. Read its structure again, then start again. Nothing was changed.",
          statement: null,
          kept: 0,
          error: null,
        })
        assert.ok(!sent().includes(settings) && !sent().includes(first))
      }
    }
  })
})

describe("nothing is sent", () => {
  test("on a read-only connection", async () => {
    connection = connectTo({ ...target, readOnly: true })
    await assert.rejects(
      changeStructure(connection, planWith()),
      new RefusedError("This profile is read-only. Nothing was changed."),
    )
    assert.deepEqual(connection.statements, [])
  })

  test("while a transaction of the user is open, failed or not", async () => {
    const open = new RefusedError(
      "A transaction is open. Run COMMIT or ROLLBACK before you change a table.",
    )
    for (const transaction of [true, false]) {
      connection = connectTo(target)
      await connection.query("BEGIN")
      await assert.rejects(changeStructure(connection, planWith({ transaction })), open)
      assert.equal(connection.transactionState, "in-transaction")
      await assert.rejects(connection.query("nonsense"))
      assert.equal(connection.transactionState, "failed")
      await assert.rejects(changeStructure(connection, planWith({ transaction })), open)
      assert.deepEqual(sent(), ["BEGIN", "nonsense"])
    }
  })
})

describe("a connection that is lost", () => {
  const uncertain =
    "The connection was lost while the table was being changed. The table may have been changed: read its structure again before you try again."

  test("during the commit may have changed the table", async () => {
    connection.before.set("COMMIT", () => connection.drop())
    assert.equal(await messageOfLoss(planWith()), uncertain)
    // The settings went with the session.
    assert.equal(sent().at(-1), second)
  })

  test("during a statement without a transaction may have changed it too", async () => {
    connection.before.set(first, () => connection.drop())
    const plan = planWith({ transaction: false })
    assert.equal(await messageOfLoss(plan), uncertain)

    connection = connectTo(target)
    connection.before.set(second, () => connection.drop())
    assert.equal(
      await messageOfLoss(plan),
      `${uncertain} 1 statement of 2 had run, and what it changed stays.`,
    )
  })

  test("before that changed nothing", async () => {
    const nothing = "The connection was lost. Nothing was changed."
    connection.before.set(second, () => connection.drop())
    assert.equal(await messageOfLoss(planWith()), nothing)

    connection = connectTo(target)
    connection.before.set(settings, () => connection.drop())
    assert.equal(await messageOfLoss(planWith({ transaction: false })), nothing)
  })
})
