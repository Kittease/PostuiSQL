// The plans of two versions of MySQL and two of MariaDB. They are started for this file, and removed
// after it. `explain-tree.test.ts` and `explain-json.test.ts` have the details of what is read.
import assert from "node:assert/strict"
import { after, before, describe, test } from "node:test"
import { errorOf, readValue, same } from "../../../test/helpers/connection.ts"
import {
  type LoginServer,
  onEach,
  rootPassword,
  startLoginServers,
} from "../../../test/helpers/login-servers.ts"
import { nodesOf, outlineOf } from "../../../test/helpers/plans.ts"
import { timeLimit } from "../../../test/helpers/speed.ts"
import type { Connection } from "../../core/connection.ts"
import { isCancelled, RefusedError, ServerError } from "../../core/errors.ts"
import type { PlanNode, QueryPlan, ReadPlan, ReadPlanOptions } from "../../core/plan.ts"
import { mariadbDialect } from "../mariadb/dialect.ts"
import { readPlan as readMariadbPlan } from "../mariadb/explain.ts"
import { openConnection } from "./client/connection.ts"
import { mysqlDialect } from "./dialect.ts"
import { readPlan as readMysqlPlan } from "./explain.ts"

const planOnly: ReadPlanOptions = { analyze: false }
const measured: ReadPlanOptions = { analyze: true }

/** A query of a minute or more, which does not wait: MySQL ends a wait as if nothing happened. */
const slow = "SELECT count(a.total + b.total + c.total) FROM orders a, orders b, orders c, orders d"

const join = `SELECT c.name, o.total FROM customers c JOIN orders o ON o.customer_id = c.id
  WHERE c.city = 'city 1' ORDER BY o.total DESC`

/** A connection to one server, with what reads the plans of its engine. */
interface Subject {
  readonly isMariaDb: boolean
  readonly connection: Connection
  readonly read: (sql: string, options: ReadPlanOptions) => Promise<ReadPlan>
}

async function withSubject(
  { port, version }: LoginServer,
  use: (subject: Subject) => Promise<void>,
  changes: { readonly statementTimeoutMs?: number; readonly readOnly?: boolean } = {},
): Promise<void> {
  const { isMariaDb } = version
  const connection = await openConnection(
    {
      host: "localhost",
      port,
      database: "shop",
      user: "root",
      sslMode: "require",
      sslRootCert: null,
      readOnly: changes.readOnly ?? false,
    },
    rootPassword,
    {
      dialect: isMariaDb ? mariadbDialect : mysqlDialect,
      allowCleartextPassword: true,
      timeoutMs: 120_000,
      statementTimeoutMs: changes.statementTimeoutMs,
    },
  )
  const readPlan = isMariaDb ? readMariadbPlan : readMysqlPlan
  try {
    await use({ isMariaDb, connection, read: (sql, options) => readPlan(connection, sql, options) })
  } finally {
    await connection.close()
  }
}

async function planOf(
  { read }: Subject,
  sql: string,
  options: ReadPlanOptions,
): Promise<QueryPlan> {
  const { plans, text } = await read(sql, options)
  const plan = plans.at(0)
  assert.ok(plan !== undefined && plans.length === 1, sql)
  // It is copied as JSON.
  assert.ok(typeof JSON.parse(text) === "object", sql)
  return plan
}

/** The nodes that read a table or an index. */
function readersOf(root: PlanNode): readonly PlanNode[] {
  return nodesOf(root).filter(({ type }) => /(?:scan|lookup)$/.test(type))
}

async function refusalOf(promise: Promise<unknown>): Promise<string> {
  const error = await errorOf(promise)
  assert.ok(error instanceof RefusedError, String(error))
  return error.message
}

const logged = (connection: Connection) => readValue(connection, "SELECT count(*) FROM log")

let servers: readonly LoginServer[] = []

before(async () => {
  servers = await startLoginServers()
  await onEach(servers, async (server) => {
    server.run(`
      SET GLOBAL log_bin_trust_function_creators = 1;
      CREATE DATABASE shop;
      USE shop;
      CREATE TABLE digits (d INT PRIMARY KEY);
      INSERT INTO digits VALUES (0), (1), (2), (3), (4), (5), (6), (7), (8), (9);
      CREATE TABLE customers (
        id INT PRIMARY KEY, name VARCHAR(50), city VARCHAR(50), KEY customers_city (city)
      );
      CREATE TABLE orders (
        id INT PRIMARY KEY, customer_id INT, total DECIMAL(10, 2), KEY orders_customer (customer_id)
      );
      CREATE TABLE log (id INT PRIMARY KEY AUTO_INCREMENT, n INT);
      INSERT INTO customers SELECT n, concat('name ', n), concat('city ', n % 20)
        FROM (SELECT 1 + a.d + 10 * b.d + 100 * c.d AS n FROM digits a, digits b, digits c) AS s;
      INSERT INTO orders SELECT id * 2, id, id FROM customers;
      INSERT INTO orders SELECT id * 2 + 1, id, id FROM customers;
      ANALYZE TABLE customers, orders;
      DELIMITER $$
      CREATE FUNCTION writes(x INT) RETURNS INT
        BEGIN INSERT INTO log (n) VALUES (x); RETURN x; END $$
      DELIMITER ;
    `)
  })
})

after(() => {
  for (const server of servers) {
    server.stop()
  }
})

describe("the plan of a statement", () => {
  test("has the steps and the rows that are expected, and nothing measured", async () => {
    await onEach(servers, (server) =>
      withSubject(server, async (subject) => {
        const { root, executionMs } = await planOf(subject, join, planOnly)
        assert.equal(executionMs, null)
        const outline = outlineOf(root)
        assert.match(outline, /Sort: o\.total desc/i)
        assert.match(outline, /Index lookup on c using customers_city/)
        assert.match(outline, /Index lookup on o using orders_customer/)
        same(
          readersOf(root).map(({ estimatedRows }) => estimatedRows),
          // MariaDB 10.11 rounds the two orders of a customer down.
          [50, server.version.image === "mariadb:10.11" ? 1 : 2],
        )
        for (const node of nodesOf(root)) {
          same([node.loops, node.actualRows, node.inclusiveMs], [null, null, null])
          same([node.slowest, node.misestimate], [false, null])
        }
        // MariaDB gives a cost from version 11 on.
        assert.equal(root.totalCost === null, server.version.image === "mariadb:10.11")
      }),
    )
  })

  test("is given for every kind of statement that reads or changes rows", async () => {
    const statements: readonly (readonly [sql: string, outline: RegExp])[] = [
      ["SELECT 1", /./],
      ["SELECT * FROM orders WHERE id = 5", /./],
      ["SELECT city, count(*) FROM customers GROUP BY city HAVING count(*) > 1", /customers/],
      [
        "SELECT id, (SELECT count(*) FROM orders o WHERE o.customer_id = c.id) FROM customers c",
        /Select #2[\s\S]*lookup on o using orders_customer/,
      ],
      [
        "SELECT id FROM orders UNION SELECT id FROM customers",
        /union[\s\S]*orders[\s\S]*customers/i,
      ],
      [
        "WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM s WHERE n < 5) SELECT * FROM s",
        /recursive/i,
      ],
      ["SELECT a.id FROM customers a JOIN customers b ON a.name = b.name", /join|loop/i],
      ["SELECT row_number() OVER (ORDER BY total) FROM orders", /Window/],
      ["SELECT * FROM orders WHERE total > 3 FOR UPDATE", /Table scan on orders/],
      ["-- a comment\nINSERT INTO log (n) VALUES (1);", /^Insert/],
      ["INSERT INTO log (n) SELECT id FROM orders", /^Insert[\s\S]*scan on orders/],
      ["REPLACE INTO log SELECT id, id FROM orders", /scan on orders/],
      [
        "UPDATE orders SET total = 0 WHERE customer_id = 3",
        /^Update[\s\S]*Index range scan on orders using orders_customer/,
      ],
      ["UPDATE orders SET total = 0 WHERE 1 = 0", /^Update\n {2}Impossible WHERE/],
      ["DELETE FROM orders WHERE total > 5", /^Delete[\s\S]*Table scan on orders/],
      ["DELETE FROM orders", /^Delete/],
      [
        "DELETE o FROM orders o JOIN customers c ON c.id = o.customer_id WHERE c.city = 'city 1'",
        /^Delete[\s\S]*customers_city[\s\S]*orders_customer/,
      ],
      [
        "UPDATE orders SET total = (SELECT max(id) FROM customers c WHERE c.id = customer_id) WHERE id < 50",
        /^Update[\s\S]*Select #2[\s\S]* on c using PRIMARY/,
      ],
    ]
    await onEach(servers, (server) =>
      withSubject(server, async (subject) => {
        const { connection } = subject
        for (const [sql, outline] of statements) {
          const { root } = await planOf(subject, sql, planOnly)
          assert.match(outlineOf(root), outline)
          assert.equal(connection.transactionState, "idle")
        }
        same(
          [await logged(connection), await readValue(connection, "SELECT sum(total) FROM orders")],
          ["0", "1001000.00"],
        )
      }),
    )
  })

  test("is the one for the values of the parameters", async () => {
    await onEach(servers, (server) =>
      withSubject(server, async (subject) => {
        const sql = "SELECT * FROM orders WHERE customer_id > ? AND total <> '?'"
        const expected: number[] = []
        for (const value of ["998", "1"]) {
          const { root } = await planOf(subject, sql, { analyze: false, params: [value] })
          expected.push(readersOf(root).at(0)?.estimatedRows ?? -1)
        }
        const [few = 0, many = 0] = expected
        assert.ok(few > 0 && few < 10 && many > 500, expected.join())
        const update = "UPDATE orders SET total = ? WHERE id = ?"
        const both: ReadPlanOptions = { analyze: false, params: ["1", "2"] }
        const { root } = await planOf(subject, update, both)
        assert.match(outlineOf(root), /^Update[\s\S]* on orders using PRIMARY/)
        const missing: ReadPlanOptions = { analyze: false, params: ["1"] }
        assert.notEqual(await refusalOf(subject.read(update, missing)), "")
      }),
    )
  })
})

describe("a statement that is measured", () => {
  test("has the time, the rows and the loops of its steps", async () => {
    await onEach(servers, (server) =>
      withSubject(server, async (subject) => {
        const { root, planningMs, executionMs } = await planOf(subject, join, measured)
        same(
          readersOf(root).map(({ actualRows, loops }) => [actualRows, loops]),
          [
            [50, 1],
            [2, 50],
          ],
        )
        const nodes = nodesOf(root)
        assert.equal(nodes.filter(({ slowest }) => slowest).length, 1)
        assert.ok((root.inclusiveMs ?? 0) > 0)
        const own = nodes.reduce((sum, { exclusiveMs }) => sum + (exclusiveMs ?? 0), 0)
        const ratio = own / (root.inclusiveMs ?? 1)
        assert.ok(ratio > 0.5 && ratio < 1.5, `the steps make ${ratio} of the whole`)
        // MySQL tells neither.
        same([planningMs !== null, executionMs !== null], [subject.isMariaDb, subject.isMariaDb])
      }),
    )
  })

  test("says what never ran, and does not blame an estimate for a limit", async () => {
    await onEach(servers, (server) =>
      withSubject(server, async (subject) => {
        const nothing = `SELECT * FROM customers c JOIN orders o ON o.customer_id = c.id
          WHERE c.city = 'nowhere'`
        const readers = readersOf((await planOf(subject, nothing, measured)).root)
        same(
          readers.map(({ loops, inclusiveMs }) => [loops, inclusiveMs === 0]),
          [
            [1, false],
            [0, true],
          ],
        )
        const limited = "SELECT * FROM orders LIMIT 3"
        const [scan] = readersOf((await planOf(subject, limited, measured)).root)
        same([scan?.actualRows, scan?.misestimate], [3, null])
      }),
    )
  })

  test("must read only", async () => {
    await onEach(servers, (server) =>
      withSubject(server, async (subject) => {
        const { connection, read } = subject
        for (const sql of [
          "DELETE FROM orders",
          "UPDATE orders SET total = 0",
          "INSERT INTO log (n) VALUES (1)",
          "SELECT * FROM orders FOR UPDATE",
          "/*! DELETE FROM orders */",
        ]) {
          assert.match(await refusalOf(read(sql, measured)), /^Only statements that read can be/)
        }
        assert.equal(await readValue(connection, "SELECT count(*) FROM orders"), "2000")
      }),
    )
  })

  test("is stopped by a request, and the connection stays usable", async () => {
    await onEach(servers, (server) =>
      withSubject(server, async (subject) => {
        const { connection, read } = subject
        const controller = new AbortController()
        const { signal } = controller
        const started = Date.now()
        const reading = errorOf(read(slow, { analyze: true, signal }))
        setTimeout(() => controller.abort(), 300)
        const error = await reading
        assert.ok(isCancelled(error), String(error))
        assert.ok(Date.now() - started < timeLimit(10_000))
        assert.equal(connection.transactionState, "idle")
        assert.ok(isCancelled(await errorOf(read("SELECT 1", { analyze: false, signal }))))
        assert.equal(await readValue(connection, "SELECT 'usable'"), "usable")
      }),
    )
  })

  test("is an error past the limit of time, never a part of its plan", async () => {
    await onEach(servers, (server) =>
      withSubject(
        server,
        async ({ connection, read }) => {
          const error = await errorOf(read(slow, measured))
          assert.ok(error instanceof ServerError, String(error))
          assert.equal(error.problem, "cancelled")
          assert.equal(connection.transactionState, "idle")
        },
        { statementTimeoutMs: 300 },
      ),
    )
  })
})

describe("what a plan would write", () => {
  /** Both servers run such a sub-query to plan the statement. */
  const writing =
    "SELECT * FROM orders WHERE id = (SELECT max(writes(id)) FROM customers WHERE id = 4)"

  test("is refused by the server, as it would stay", async () => {
    await onEach(servers, (server) =>
      withSubject(server, async ({ connection, read }) => {
        // This is why: an EXPLAIN alone writes.
        await connection.query("BEGIN")
        await connection.query(`EXPLAIN ${writing}`)
        assert.equal(await logged(connection), "1")
        await connection.query("ROLLBACK")
        for (const options of [planOnly, measured]) {
          const message = await refusalOf(read(writing, options))
          assert.match(message, /^This statement calls a function that writes/)
        }
        same([await logged(connection), connection.transactionState], ["0", "idle"])
      }),
    )
  })

  test("is undone when the statement writes itself", async () => {
    await onEach(servers, (server) =>
      withSubject(server, async (subject) => {
        const { connection } = subject
        const sql =
          "UPDATE orders SET total = 0 WHERE id = (SELECT max(writes(id)) FROM customers WHERE id = 4)"
        assert.match(outlineOf((await planOf(subject, sql, planOnly)).root), /^Update/)
        same([await logged(connection), connection.transactionState], ["0", "idle"])
      }),
    )
  })

  test("is undone in the transaction of the user, which keeps what was done before", async () => {
    await onEach(servers, (server) =>
      withSubject(server, async (subject) => {
        const { connection, read } = subject
        await connection.query("BEGIN; INSERT INTO log (n) VALUES (1)")
        await planOf(subject, writing, planOnly)
        await planOf(subject, writing, measured)
        await planOf(subject, "DELETE FROM log", planOnly)
        assert.ok((await errorOf(read("SELECT nope", planOnly))) instanceof ServerError)
        const controller = new AbortController()
        const reading = errorOf(read(slow, { analyze: true, signal: controller.signal }))
        setTimeout(() => controller.abort(), 300)
        assert.ok(isCancelled(await reading))
        same([await logged(connection), connection.transactionState], ["1", "in-transaction"])
        await connection.query("ROLLBACK")
        assert.equal(await logged(connection), "0")
      }),
    )
  })

  test("is not planned where nothing can be written", async () => {
    await onEach(servers, (server) =>
      withSubject(server, async (subject) => {
        const { connection, read } = subject
        await connection.query("START TRANSACTION READ ONLY")
        await planOf(subject, "SELECT * FROM orders", planOnly)
        const message = await refusalOf(read("DELETE FROM orders", planOnly))
        assert.match(message, /^The server does not plan a statement that writes while nothing can/)
        await connection.query("ROLLBACK")
      }),
    )
  })

  test("is refused on a read-only profile, where what reads is planned and measured", async () => {
    await onEach(servers, (server) =>
      withSubject(
        server,
        async (subject) => {
          const { connection, read } = subject
          const check = async () => {
            const state = connection.transactionState
            for (const options of [planOnly, measured]) {
              assert.match(outlineOf((await planOf(subject, join, options)).root), /customers_city/)
              const refusal = await refusalOf(read(writing, options))
              assert.match(refusal, /^This statement calls a function that writes/)
              assert.equal(connection.transactionState, state)
            }
            for (const sql of ["DELETE FROM orders", "INSERT INTO log (n) VALUES (1)"]) {
              const refusal = await refusalOf(read(sql, planOnly))
              assert.match(refusal, /^The server does not plan a statement that writes while/)
              assert.equal(connection.transactionState, state)
            }
          }
          await check()
          await connection.query("BEGIN")
          await check()
          assert.equal(connection.transactionState, "in-transaction")
          await connection.query("ROLLBACK")
          assert.equal(await logged(connection), "0")
        },
        { readOnly: true },
      ),
    )
  })
})

test("what has no plan is refused before the server is asked", async () => {
  await onEach(servers, (server) =>
    withSubject(server, async ({ connection, read }) => {
      const cases: readonly (readonly [sql: string, message: RegExp])[] = [
        ["-- nothing", /^There is no statement to explain/],
        ["SELECT 1; DELETE FROM orders", /^Only one statement can be explained/],
        ["explain SELECT 1", /^This statement is an EXPLAIN already/],
        ["ANALYZE SELECT 1", /^This statement is an ANALYZE already/],
        ["CREATE TABLE other (a INT)", /^This statement has no plan/],
        ["CALL anything()", /^This statement has no plan/],
        ["SET @a = 1", /^This statement has no plan/],
      ]
      for (const [sql, message] of cases) {
        assert.match(await refusalOf(read(sql, planOnly)), message)
      }
      const error = await errorOf(read("SELECT nope FROM orders", planOnly))
      assert.ok(error instanceof ServerError, String(error))
      assert.match(error.message, /^Unknown column 'nope'/)
      assert.equal(error.position, null)
      assert.equal(connection.transactionState, "idle")
    }),
  )
})
