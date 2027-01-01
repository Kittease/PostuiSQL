// Which cells can be edited, on two versions of MySQL and two of MariaDB. The servers do not say where
// the columns of a query inside another one are from, and some of what they say is wrong.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { type Subject, withSubject } from "../../../test/engines/mysql/subject.ts"
import { same } from "../../../test/helpers/connection.ts"
import { onEach, useLoginServers } from "../../../test/helpers/login-servers.ts"
import type { Field } from "../../core/index.ts"
import { analyzeEditability } from "../../db/editability.ts"
import { addCondition, addSort } from "../../sql/rewrite.ts"

// The server of these containers tells `people` from `People`, as most on Linux do.
const servers = useLoginServers((server) => {
  server.run(`
    CREATE DATABASE shop;
    USE shop;
    CREATE TABLE people (id INT PRIMARY KEY, name VARCHAR(20), boss INT);
    CREATE TABLE People (id INT PRIMARY KEY, name VARCHAR(20), boss INT);
    CREATE TABLE orders (id INT PRIMARY KEY, person INT, total INT);
    CREATE TABLE q (id INT PRIMARY KEY, name VARCHAR(20), boss INT);
    INSERT INTO people VALUES (1, 'Ada', NULL), (2, 'Bob', 1);
    INSERT INTO People VALUES (1, 'Other', NULL), (2, 'Else', 1);
    INSERT INTO orders VALUES (10, 1, 5);
    INSERT INTO q VALUES (1, 'Quinn', NULL);
    CREATE VIEW v AS SELECT id, name, boss FROM people;
    CREATE PROCEDURE pairs() SELECT a.id, b.name FROM people a JOIN people b ON b.boss = a.id;
  `)
})

/** What each column of a result edits, such as `people.name`, or `-` when it is locked. */
async function targets({ connection, catalog, engine }: Subject, sql: string): Promise<string> {
  const snapshot = await catalog.snapshot(connection)
  const written = (fields: readonly Field[]) =>
    analyzeEditability(fields, sql, snapshot, engine)
      .columns.map((one) =>
        one.kind === "editable"
          ? `${one.relation.name}.${one.column} by ${one.key.map(({ field }) => field).join()}`
          : "-",
      )
      .join(", ")
  const found = written((await connection.query(sql)).at(-1)?.fields ?? [])
  same(written((await connection.execute(sql, [])).fields), found)
  const portal = await connection.openPortal(sql, [])
  same(written(portal.fields), found)
  await portal.close()
  return found
}

const cases: readonly (readonly [sql: string, expected: string])[] = [
  // What the servers say of the tables of the query itself is right.
  ["SELECT * FROM people", "people.id by 0, people.name by 0, people.boss by 0"],
  ["SELECT boss AS name, id FROM people AS q", "people.boss by 1, people.id by 1"],
  [
    "SELECT o.id, o.total, p.id, p.name FROM orders o JOIN people p ON p.id = o.person",
    "orders.id by 0, orders.total by 0, people.id by 2, people.name by 2",
  ],
  ["SELECT name FROM people", "-"],
  ["SELECT id, name, 1 + 1 FROM v", "-, -, -"],
  ["SELECT a.id, b.name FROM people a JOIN people b ON b.boss = a.id", "-, -"],
  // A filter around it: the columns are those of the query inside, and never those of the table `q`.
  ["SELECT * FROM (SELECT id, name FROM people) AS q", "people.id by 0, people.name by 0"],
  [
    "SELECT * FROM (SELECT id, boss AS name FROM people) AS q WHERE name IS NULL",
    "people.id by 0, people.boss by 0",
  ],
  ["SELECT * FROM (SELECT id, name FROM people LIMIT 1) AS q", "people.id by 0, people.name by 0"],
  [
    "SELECT * FROM (SELECT * FROM (SELECT id, name FROM people) AS people) AS q ORDER BY id",
    "people.id by 0, people.name by 0",
  ],
  [
    "SELECT * FROM (SELECT id, max(name) AS name FROM people GROUP BY id) AS q",
    "people.id by 0, -",
  ],
  ["SELECT * FROM (SELECT * FROM v) AS q", "-, -, -"],
  ["SELECT * FROM (SELECT a.id, b.name FROM people a JOIN people b) AS q", "-, -"],
  // Any other query inside locks its own columns, and not those beside them.
  ["SELECT id, name FROM (SELECT id, name FROM people) AS q", "-, -"],
  ["WITH q AS (SELECT id, name FROM people) SELECT * FROM q", "-, -"],
  ["WITH c AS (SELECT id, name FROM people) SELECT * FROM c AS q", "-, -"],
  ["SELECT * FROM (SELECT id FROM people UNION SELECT id FROM orders) AS q", "-"],
  [
    "SELECT o.id, o.total, q.name FROM orders o JOIN (SELECT id, name FROM people) AS q ON q.id = o.person",
    "orders.id by 0, orders.total by 0, -",
  ],
  ["CALL pairs()", "-, -"],
  // `people` and `People` are two tables, and the text does not always tell which one is read twice.
  ["SELECT id, name FROM People", "People.id by 0, People.name by 0"],
  ["SELECT a.id, b.name FROM People a JOIN People b ON b.boss = a.id", "-, -"],
]

describe("what can be edited in", () => {
  for (const [sql, expected] of cases) {
    test(sql, async () => {
      await onEach(servers, (server) =>
        withSubject(server, async (subject) => {
          same(await targets(subject, sql), expected)
        }),
      )
    })
  }

  test("a filter of the interface around a query with GROUP BY", async () => {
    await onEach(servers, (server) =>
      withSubject(
        server,
        async (subject) => {
          const { dialect } = subject.engine
          const filtered = addSort(
            addCondition(
              "SELECT id, name, count(*) AS n FROM people GROUP BY id",
              { kind: "column", column: "id", operator: ">", values: ["0"] },
              dialect,
            ),
            { kind: "column", column: "name", descending: true },
            dialect,
          )
          assert.match(filtered, /^SELECT \* FROM \(/)
          same(await targets(subject, filtered), "people.id by 0, people.name by 0, -")
        },
        true,
      ),
    )
  })
})
