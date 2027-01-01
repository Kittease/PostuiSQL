// The change queue on two versions of MySQL and two of MariaDB: what is written, what is undone, and
// what a table that cannot undo a change keeps.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { type Subject, withSubject } from "../../../test/engines/mysql/subject.ts"
import { errorOf, readValue, same } from "../../../test/helpers/connection.ts"
import { onEach, useLoginServers } from "../../../test/helpers/login-servers.ts"
import {
  type AppliedChange,
  type ApplyFailure,
  type Assignment,
  type Change,
  type Connection,
  isCancelled,
  type NewValue,
  type OriginalValue,
  RefusedError,
  type Value,
} from "../../core/index.ts"

const servers = useLoginServers((server) => {
  server.run(`
    CREATE DATABASE shop;
    USE shop;
    CREATE TABLE people (
      id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(20) NOT NULL, age TINYINT,
      level INT NOT NULL DEFAULT 7, UNIQUE KEY (name)
    );
    CREATE TABLE pets (
      id INT PRIMARY KEY, owner INT NOT NULL, FOREIGN KEY (owner) REFERENCES people (id)
    );
    CREATE TABLE logs (id INT AUTO_INCREMENT PRIMARY KEY, line VARCHAR(20)) ENGINE = MyISAM;
    CREATE TABLE tokens (token CHAR(36) PRIMARY KEY, label VARCHAR(20));
    CREATE TRIGGER tokens_choose BEFORE INSERT ON tokens FOR EACH ROW SET NEW.token = UUID();
    CREATE TABLE watched (id INT PRIMARY KEY, n INT);
    CREATE TRIGGER watched_logs AFTER UPDATE ON watched FOR EACH ROW
      INSERT INTO logs (line) VALUES ('watched');
  `)
})

/** Puts the rows of every test back. It must not block: the tests of the other servers still run. */
async function reset(connection: Connection): Promise<void> {
  await connection.query(`
    DELETE FROM pets; DELETE FROM people; DELETE FROM tokens; DELETE FROM watched;
    TRUNCATE logs;
    ALTER TABLE people AUTO_INCREMENT = 10;
    INSERT INTO people VALUES (1, 'Ada', 36, 1), (2, 'Bob', NULL, 2), (3, 'Cleo', 50, 3);
    INSERT INTO pets VALUES (1, 3);
    INSERT INTO logs VALUES (1, 'one'), (2, 'two');
    INSERT INTO watched VALUES (1, 1);
  `)
}

const onServers = (use: (subject: Subject) => Promise<void>) =>
  onEach(servers, (server) =>
    withSubject(server, async (subject) => {
      await reset(subject.connection)
      await use(subject)
    }),
  )

const to = (value: Value): NewValue => ({ kind: "value", value })

function update(
  id: string,
  table: string,
  key: string,
  column: string,
  from: Value,
  now: NewValue,
) {
  const change: Change = {
    kind: "update",
    id,
    relation: { schema: "shop", name: table },
    key: [{ column: "id", value: key }],
    edits: [{ column, from, to: now }],
  }
  return change
}

function insert(id: string, table: string, values: readonly [string, NewValue][]): Change {
  const assigned = values.map(([column, now]): Assignment => ({ column, to: now }))
  return { kind: "insert", id, relation: { schema: "shop", name: table }, values: assigned }
}

function remove(
  id: string,
  table: string,
  key: string,
  original: readonly OriginalValue[],
): Change {
  const relation = { schema: "shop", name: table }
  return { kind: "delete", id, relation, key: [{ column: "id", value: key }], original }
}

function describeRow({ changeId, row }: AppliedChange): string {
  const values = row === null ? "deleted" : row.map(({ value }) => value ?? "null").join(" ")
  return `${changeId}: ${values}`
}

async function written({ apply, connection }: Subject, changes: readonly Change[]) {
  const result = await apply(connection, changes)
  assert.ok(result.ok, result.ok ? "" : result.message)
  return result.applied.map(describeRow)
}

async function refused(
  { apply, connection }: Subject,
  changes: readonly Change[],
): Promise<ApplyFailure> {
  const result = await apply(connection, changes)
  assert.ok(!result.ok, "It was accepted.")
  same(connection.transactionState, "idle")
  return result
}

const all = (connection: Connection, table: string) =>
  readValue(
    connection,
    `SELECT GROUP_CONCAT(CONCAT_WS(' ', ${table === "logs" ? "id, line" : "id, name, age, level"})
     ORDER BY id SEPARATOR ', ') FROM ${table}`,
  )

const untouched = "1 Ada 36 1, 2 Bob 2, 3 Cleo 50 3"

describe("the queue", () => {
  test("writes every change and gives the rows as they are now", async () => {
    await onServers(async (subject) => {
      same<readonly string[]>(
        await written(subject, [
          insert("cat", "pets", [
            ["id", to("2")],
            ["owner", to("20")],
          ]),
          insert("given", "people", [
            ["id", to("20")],
            ["name", to("Dan")],
          ]),
          insert("numbered", "people", [
            ["name", to("Eve")],
            ["age", to("5")],
          ]),
          update("same", "people", "1", "age", "36", to("36")),
          update("default", "people", "2", "level", "2", { kind: "default" }),
          remove("gone", "pets", "1", [{ column: "owner", value: "3" }]),
        ]),
        [
          "given: 20 Dan null 7",
          "numbered: 21 Eve 5 7",
          "cat: 2 20",
          "same: 1 Ada 36 1",
          "default: 2 Bob null 7",
          "gone: deleted",
        ],
      )
    })
  })

  test("follows a row whose key changes", async () => {
    await onServers(async (subject) => {
      const moved = update("moved", "people", "1", "id", "1", to("5"))
      same<readonly string[]>(await written(subject, [moved]), ["moved: 5 Ada 36 1"])
    })
  })

  test("gives an empty row, and no guess, when a trigger chooses the key", async () => {
    await onServers(async (subject) => {
      const token = insert("token", "tokens", [["label", to("a")]])
      const chosen = insert("chosen", "tokens", [["token", to("mine")]])
      same<readonly string[]>(await written(subject, [token, chosen]), ["token: ", "chosen: "])
      same(await readValue(subject.connection, "SELECT count(*) FROM tokens"), "2")
    })
  })

  test("is refused by a connection that can only read", async () => {
    await onEach(servers, async (server) => {
      await withSubject(server, ({ connection }) => reset(connection))
      const use = async ({ apply, connection }: Subject) => {
        const change = update("u", "people", "1", "age", "36", to("1"))
        assert.ok((await errorOf(apply(connection, [change]))) instanceof RefusedError)
        same(await all(connection, "people"), untouched)
      }
      await withSubject(server, use, true)
    })
  })
})

describe("a failure rolls everything back on InnoDB, for", () => {
  const good = update("good", "people", "1", "age", "36", to("37"))

  test("a conflict, which names the row", async () => {
    await onServers(async (subject) => {
      const { connection } = subject
      const changed = await refused(subject, [
        good,
        insert("new", "people", [["name", to("Dan")]]),
        update("changed", "people", "2", "level", "9", to("10")),
      ])
      same(changed.changeId, "changed")
      same(changed.problem, "conflict")
      same(changed.column, "level")
      same(
        changed.message,
        "The row of shop.people with id 2 changed since it was read (level). Nothing was written. Drop this change, refresh the rows, then make it again.",
      )
      same(changed.written, undefined)
      const gone = await refused(subject, [good, remove("gone", "people", "99", [])])
      same(gone.changeId, "gone")
      assert.match(gone.message, /with id 99 no longer exists\. Nothing was written\./)
      // The case of a text counts, which the collation does not see.
      const accents = update("case", "people", "1", "name", "ADA", to("Eve"))
      same((await refused(subject, [accents])).problem, "conflict")
      same(await all(connection, "people"), untouched)
    })
  })

  test("a conflict with what another session wrote after the transaction began", async () => {
    await onServers(async (subject) => {
      await withSubject(subject.server, async ({ connection: other }) => {
        // The queue waits for this row, and reads it as the other session leaves it.
        let pending: Promise<ApplyFailure> | null = null
        await other.transaction(async (transaction) => {
          await transaction.query("UPDATE people SET level = 8 WHERE id = 2")
          pending = refused(subject, [good, update("late", "people", "2", "level", "2", to("3"))])
          await new Promise((resolve) => {
            setTimeout(resolve, 300)
          })
        })
        assert.ok(pending !== null)
        const late: ApplyFailure = await pending
        same(late.changeId, "late")
        same(late.problem, "conflict")
        // MariaDB 11.6 and later say it themselves, without the column.
        assert.match(late.message, /changed since it was read \(level\)|changed by someone else/)
        assert.match(late.message, /Nothing was written\./)
      })
      same(await readValue(subject.connection, "SELECT age FROM people WHERE id = 1"), "36")
    })
  })

  test("a value, a constraint and a foreign key", async () => {
    await onServers(async (subject) => {
      const cases: [Change, string | null, RegExp][] = [
        [update("bad", "people", "2", "age", null, to("200")), "age", /Out of range/],
        [update("bad", "people", "2", "age", null, to("many")), "age", /^age: "many" is not/],
        [update("bad", "people", "2", "name", "Bob", to(null)), "name", /cannot be null/],
        [update("bad", "people", "2", "name", "Bob", to("Cleo")), null, /Duplicate entry/],
        [remove("bad", "people", "3", []), null, /foreign key constraint/],
      ]
      for (const [change, column, message] of cases) {
        const failure = await refused(subject, [good, change])
        same(failure.changeId, "bad")
        same(failure.problem, "constraint")
        same(failure.column, column)
        assert.match(failure.message, message)
        same(failure.written, undefined)
      }
      same(await all(subject.connection, "people"), untouched)
    })
  })

  test("a server that would write another value instead of refusing", async () => {
    await onServers(async (subject) => {
      await subject.connection.query("SET SESSION sql_mode = ''")
      const failure = await refused(subject, [
        good,
        update("cut", "people", "2", "age", null, to("200")),
      ])
      same(failure.changeId, "cut")
      same(failure.column, "age")
      assert.match(
        failure.message,
        /another value than the one it was given: .*Nothing was written/,
      )
      same(await all(subject.connection, "people"), untouched)
    })
  })
})

/** Whether a transaction cannot write in both kinds of tables. MySQL 9.7 has GTIDs by default. */
async function refusesMix({ server, connection }: Subject): Promise<boolean> {
  return (
    !server.version.isMariaDb &&
    (await readValue(connection, "SELECT @@enforce_gtid_consistency")) === "ON"
  )
}

describe("a table that cannot undo a change", () => {
  const log = update("log", "logs", "1", "line", "one", to("1st"))

  test("is told in the review, and written last", async () => {
    await onServers(async ({ connection, catalog, engine }) => {
      const { relations, foreignKeys } = await catalog.snapshot(connection)
      const tables = { relations, foreignKeys }
      const storage = (name: string) =>
        relations.find((one) => one.schema === "shop" && one.name === name)?.withoutRollback ??
        "none"
      same(storage("logs"), "MyISAM")
      same(storage("people"), "none")
      const person = update("person", "people", "1", "age", "36", to("1"))
      const { statements, warnings } = engine.buildChanges([log, person], tables)
      same<readonly string[]>(
        statements.map(({ relation }) => relation.name),
        ["people", "logs"],
      )
      same<readonly string[]>(warnings, [
        "These changes are not all-or-nothing: MyISAM cannot undo what it wrote in shop.logs. If one of them fails, those already written there stay.",
      ])
      same(engine.buildChanges([person], tables).warnings.length, 0)
    })
  })

  test("keeps nothing when a conflict can be found before", async () => {
    await onServers(async (subject) => {
      const stale = update("stale", "logs", "2", "line", "three", to("2nd"))
      const person = update("person", "people", "1", "age", "36", to("1"))
      const failure = await refused(subject, [log, person, stale])
      same(failure.changeId, "stale")
      same(failure.written, undefined)
      assert.match(failure.message, /Nothing was written\./)
      same(await all(subject.connection, "logs"), "1 one, 2 two")
      same(await all(subject.connection, "people"), untouched)
    })
  })

  test("keeps what came before a failure, which the result lists", async () => {
    await onServers(async (subject) => {
      const person = update("person", "people", "1", "age", "36", to("1"))
      const failure = await refused(subject, [
        log,
        insert("new", "logs", [["line", to("new")]]),
        insert("twice", "logs", [["id", to("2")]]),
        ...((await refusesMix(subject)) ? [] : [person]),
      ])
      same(failure.changeId, "twice")
      same<readonly string[]>((failure.written ?? []).map(describeRow), [
        "log: 1 1st",
        "new: 3 new",
      ])
      assert.match(
        failure.message,
        /^Duplicate entry .*\. 2 changes stay written in shop\.logs, which cannot undo them\. The other changes were not made\.$/,
      )
      assert.doesNotMatch(failure.message, /Nothing was written/)
      same(await all(subject.connection, "logs"), "1 1st, 2 two, 3 new")
      same(await all(subject.connection, "people"), untouched)
    })
  })

  test("is written with the others, or refused by a server with GTIDs", async () => {
    await onServers(async (subject) => {
      const person = update("person", "people", "1", "age", "36", to("1"))
      if (await refusesMix(subject)) {
        const failure = await refused(subject, [log, person])
        same(failure.changeId, "log")
        same(failure.written, undefined)
        assert.match(
          failure.message,
          /GTID.* Nothing was written\. Apply the changes to shop\.logs apart from the others\.$/,
        )
        same(await all(subject.connection, "people"), untouched)
        same<readonly string[]>(await written(subject, [person]), ["person: 1 Ada 1 1"])
        same<readonly string[]>(await written(subject, [log]), ["log: 1 1st"])
      } else {
        const rows = ["person: 1 Ada 1 1", "log: 1 1st"]
        same<readonly string[]>(await written(subject, [log, person]), rows)
      }
    })
  })

  test("is told when only a trigger wrote in it", async () => {
    await onServers(async (subject) => {
      if (await refusesMix(subject)) {
        // The trigger fails for everyone there.
        return
      }
      const failure = await refused(subject, [
        update("watched", "watched", "1", "n", "1", to("2")),
        update("bad", "people", "1", "age", "40", to("41")),
      ])
      same(failure.changeId, "bad")
      same(failure.written?.length, 0)
      assert.match(failure.message, /were undone, except what was written in a table/)
      assert.doesNotMatch(failure.message, /Nothing was written/)
      same(await readValue(subject.connection, "SELECT n FROM watched"), "1")
      same(await readValue(subject.connection, "SELECT count(*) FROM logs"), "3")
    })
  })
})

test("a queue that is stopped while it waits writes nothing", async () => {
  await onServers(async (subject) => {
    await withSubject(subject.server, async ({ connection: other }) => {
      await other.transaction(async (transaction) => {
        await transaction.query("UPDATE people SET level = 8 WHERE id = 2")
        const controller = new AbortController()
        const waiting = errorOf(
          subject.apply(
            subject.connection,
            [
              update("first", "people", "1", "age", "36", to("1")),
              update("second", "people", "2", "level", "2", to("3")),
            ],
            { signal: controller.signal },
          ),
        )
        setTimeout(() => controller.abort(), 300)
        assert.ok(isCancelled(await waiting))
      })
    })
    same(await readValue(subject.connection, "SELECT age FROM people WHERE id = 1"), "36")
  })
})
