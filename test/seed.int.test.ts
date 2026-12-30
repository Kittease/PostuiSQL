import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { after, describe, test } from "node:test"
import {
  databaseExists,
  dropDatabase,
  dropRole,
  dropStaleObjects,
  loadSeed,
  psql,
  resetDatabase,
  roleExists,
  temporaryName,
} from "../scripts/database.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { timeLimit } from "./helpers/speed.ts"

const relations = `
  SELECT c.oid::regclass
  FROM pg_class AS c
  WHERE c.relnamespace IN ('public'::regnamespace, 'audit'::regnamespace)
    AND c.relkind IN ('r', 'v', 'm')
  ORDER BY c.oid::regclass::text`

/** One line per table, view and materialized view, with a checksum of its rows. */
function checksums(database: string): string {
  const queries = psql(database, relations)
    .split("\n")
    .map((name) => {
      const label = name.replaceAll("'", "''")
      return `SELECT '${label}', count(*), sum(hashtextextended(t::text, 0)) FROM ${name} AS t;`
    })
  return psql(database, queries.join("\n"))
}

describe("the seed", () => {
  const db = createTestDatabase()

  test("fills audit.events with a million rows", () => {
    assert.equal(db.psql("SELECT count(*) FROM audit.events"), "1000000")
  })

  test("loads in under 60 seconds and always gives the same rows", () => {
    const name = temporaryName()
    after(() => dropDatabase(name))
    const start = performance.now()
    loadSeed(name)
    const seconds = (performance.now() - start) / 1000
    assert.ok(seconds < timeLimit(60), `it took ${seconds} s`)
    assert.equal(checksums(name), checksums(db.name))
  })

  test("contains every kind of column", () => {
    const kinds = {
      enum: "data_type = 'USER-DEFINED' AND udt_name IN (SELECT typname FROM pg_type WHERE typtype = 'e')",
      domain: "domain_name IS NOT NULL",
      jsonb: "data_type = 'jsonb'",
      array: "data_type = 'ARRAY'",
      bytea: "data_type = 'bytea'",
      numeric: "data_type = 'numeric'",
      timestamptz: "data_type = 'timestamp with time zone'",
      interval: "data_type = 'interval'",
      uuid: "data_type = 'uuid'",
      nullable: "is_nullable = 'YES'",
      generated: "is_generated = 'ALWAYS'",
      identity: "is_identity = 'YES'",
    }
    const columns = Object.entries(kinds).map(
      ([kind, condition]) => `SELECT '${kind}' WHERE EXISTS (
        SELECT FROM information_schema.columns
        WHERE table_schema IN ('public', 'audit') AND ${condition}
      );`,
    )
    assert.deepEqual(db.psql(columns.join("\n")).split("\n"), Object.keys(kinds))
  })

  test("contains a composite key, a table without a primary key, views and triggers", () => {
    const keyColumns = (table: string) =>
      db.psql(`SELECT coalesce(sum(indnkeyatts), 0) FROM pg_index
               WHERE indrelid = '${table}'::regclass AND indisprimary`)
    assert.equal(keyColumns("order_items"), "1")
    assert.equal(keyColumns("order_lines"), "2")
    assert.equal(keyColumns("newsletter_signups"), "0")
    assert.equal(
      db.psql(`SELECT relname, relkind FROM pg_class
               WHERE relnamespace = 'public'::regnamespace AND relkind IN ('v', 'm') ORDER BY 1`),
      "mv_product_sales|m\nv_monthly_revenue|v",
    )
    assert.equal(
      db.psql(`BEGIN;
               UPDATE orders SET status = 'refunded' WHERE id = 1;
               SELECT updated_at = now() FROM orders WHERE id = 1;
               SELECT action, entity_id FROM audit.events WHERE id > 1000000;
               ROLLBACK;`),
      "t\norder.update|1",
    )
  })
})

describe("the readonly role", () => {
  const db = createTestDatabase()

  test("reads every table and view", () => {
    const names = db.psql(relations).split("\n")
    assert.ok(names.length >= 12, names.join(", "))
    db.psql(names.map((name) => `SELECT 1 FROM ${name} LIMIT 1;`).join("\n"), "readonly")
  })

  test("cannot write", () => {
    const tables = db.psql(relations.replace("('r', 'v', 'm')", "('r')")).split("\n")
    const writes = [
      ...tables.flatMap((table) => [
        `INSERT INTO ${table} DEFAULT VALUES`,
        `DELETE FROM ${table}`,
        `TRUNCATE ${table}`,
      ]),
      "UPDATE orders SET total = 0",
      "REFRESH MATERIALIZED VIEW mv_product_sales",
      "CREATE TABLE public.mine ()",
      "CREATE TABLE audit.mine ()",
    ]
    // Fails on the first statement that is accepted, or refused for any other reason.
    const attempts = writes.map(
      (sql) => `
        BEGIN
          EXECUTE $sql$${sql}$sql$;
          RAISE EXCEPTION $sql$accepted: ${sql}$sql$;
        EXCEPTION WHEN insufficient_privilege THEN
          refused := refused + 1;
        END;`,
    )
    const block = (body: string) =>
      `DO $do$ DECLARE refused integer := 0; BEGIN ${body}
         RAISE EXCEPTION 'refused %', refused;
       END $do$`
    assert.throws(
      () => db.psql(block(attempts.join("")), "readonly"),
      new RegExp(`refused ${writes.length}\\b`),
    )
    // The superuser gets past the privileges, so the statements themselves are sound.
    assert.throws(() => db.psql(block(attempts.join(""))), /accepted: INSERT|null value/)
  })
})

test("a reset restores the seed exactly, even while the database is in use", async () => {
  const seed = createTestDatabase()
  const changed = createTestDatabase()
  changed.psql(`
    DELETE FROM audit.events WHERE id % 2 = 0;
    UPDATE customers SET name = 'changed';
    DROP TABLE newsletter_signups;
    CREATE TABLE added ();
  `)
  assert.notEqual(checksums(changed.name), checksums(seed.name))

  const args = ["compose", "exec", "-T", "postgres", "psql", "-U", "postuisql", "-d", changed.name]
  const session = spawn("docker", args, { stdio: ["pipe", "pipe", "ignore"] })
  after(() => session.kill())
  session.stdin.write("SELECT 'connected';\n")
  await once(session.stdout, "data")

  resetDatabase(changed.name)
  assert.equal(checksums(changed.name), checksums(seed.name))
})

test("only databases and roles left behind for more than an hour are cleaned up", () => {
  const recent = createTestDatabase()
  const recentRole = recent.createRole()
  const stale = `test_${Math.floor(Date.now() / 1000) - 3700}_${crypto.randomUUID().slice(0, 8)}`
  const staleRole = `${stale}_role_1`
  after(() => {
    dropDatabase(stale)
    dropRole(staleRole)
  })
  psql("postgres", `CREATE DATABASE ${stale}`)
  // The role owns something in the database, so it can only be dropped after it.
  psql(
    stale,
    `CREATE ROLE ${staleRole}; CREATE TABLE kept (); ALTER TABLE kept OWNER TO ${staleRole}`,
  )
  dropStaleObjects()
  assert.equal(databaseExists(stale), false)
  assert.equal(databaseExists(recent.name), true)
  assert.equal(roleExists(staleRole), false)
  assert.equal(roleExists(recentRole), true)
})
