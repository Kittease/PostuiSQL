// The sizes, the roles and the grants of a real server, beyond what `test/engines/admin-checks.ts`
// checks on the seed. `test/connection-native.int.test.ts` compiles this file and runs it again as a
// native executable.
import assert from "node:assert/strict"
import { test } from "node:test"
import { connectionsTo, same } from "../../../test/helpers/connection.ts"
import { createTestDatabase } from "../../../test/helpers/db.ts"
import type { AdminQuery } from "../../core/index.ts"
import { postgresqlAdmin } from "./admin.ts"

const db = createTestDatabase()
/** One that nobody but its owner can connect to. */
const closed = createTestDatabase()
const role = db.createRole()
const group = db.createRole()
db.psql(`
  REVOKE CONNECT ON DATABASE ${closed.name} FROM PUBLIC;
  ALTER ROLE ${role} CREATEDB CONNECTION LIMIT 3 VALID UNTIL '2030-01-01 00:00:00+00';
  GRANT ${group}, pg_monitor TO ${role};

  CREATE SCHEMA rights;
  CREATE SEQUENCE rights.numbers;
  CREATE VIEW rights.seen AS SELECT 1 AS one;
  CREATE TABLE rights.parts (id int, label text) PARTITION BY RANGE (id);
  CREATE TABLE rights.part_1 PARTITION OF rights.parts FOR VALUES FROM (0) TO (10);
  CREATE INDEX parts_id ON rights.parts (id);
  CREATE TABLE rights.untouched (id int);

  GRANT CREATE ON DATABASE ${db.name} TO ${role};
  GRANT USAGE ON SCHEMA rights TO ${role};
  GRANT USAGE ON SEQUENCE rights.numbers TO ${role};
  GRANT SELECT ON rights.seen TO PUBLIC;
  GRANT SELECT ON rights.parts TO ${role} WITH GRANT OPTION;
  GRANT UPDATE ON rights.parts TO ${role};

  GRANT SELECT (id, label) ON rights.part_1 TO ${role};
  GRANT SELECT (id, label) ON rights.part_1 TO ${group} WITH GRANT OPTION;
  GRANT UPDATE (one) ON rights.seen TO PUBLIC;
  GRANT SELECT (id) ON rights.untouched TO postuisql;
  ALTER TABLE rights.untouched ADD COLUMN dropped int;
  GRANT SELECT (dropped) ON rights.untouched TO ${role};
  ALTER TABLE rights.untouched DROP COLUMN dropped;
`)
const { targetWith, withConnection } = connectionsTo(db)

/** The rows of a query, with a `|` between the values. */
async function linesOf({ sql, missing }: AdminQuery, user = "postuisql"): Promise<string[]> {
  const lines: string[] = []
  await withConnection(targetWith({ user }), async (connection) => {
    assert.ok(sql !== null, missing)
    const [result] = await connection.query(sql)
    for (const row of result?.rows ?? []) {
      lines.push(row.map((value) => value ?? "").join("|"))
    }
  })
  return lines
}

test("what was given to a role and to everybody is listed, and the owner is not", async () => {
  const lines = await linesOf(postgresqlAdmin.grants)
  same(
    lines.filter((line) => line.startsWith(`${role}|`) && !line.startsWith(`${role}|column|`)),
    [
      `${role}|database||${db.name}||CREATE|f`,
      `${role}|schema||rights||USAGE|f`,
      `${role}|sequence|rights|numbers||USAGE|f`,
      `${role}|table|rights|parts||SELECT|t`,
      `${role}|table|rights|parts||UPDATE|f`,
    ],
  )
  const ofAll = lines.filter((line) => line.startsWith("PUBLIC|"))
  assert.ok(ofAll.includes("PUBLIC|view|rights|seen||SELECT|f"), ofAll.join("\n"))
  // What a database gives to everybody when nobody changed it.
  assert.ok(ofAll.includes(`PUBLIC|database||${db.name}||CONNECT|f`), ofAll.join("\n"))
  same(
    lines.filter((line) => line.startsWith("postuisql|")),
    [],
  )
  assert.ok(!lines.some((line) => /\|(?:pg_catalog|information_schema)\|/.test(line)))
})

test("what was given on a column has a row for each column, and a dropped column has none", async () => {
  const lines = (await linesOf(postgresqlAdmin.grants)).filter((line) => line.includes("|column|"))
  const ofAll = "PUBLIC|column|rights|seen|one|UPDATE|f"
  assert.ok(lines.includes(ofAll), lines.join("\n"))
  same(
    lines.filter((line) => line !== ofAll),
    [
      `${role}|column|rights|part_1|id|SELECT|f`,
      `${role}|column|rights|part_1|label|SELECT|f`,
      `${group}|column|rights|part_1|id|SELECT|t`,
      `${group}|column|rights|part_1|label|SELECT|t`,
    ],
  )
})

test("a role has what it may do, and the roles that it is a member of", async () => {
  const lines = await linesOf(postgresqlAdmin.roles)
  const found = lines.find((line) => line.startsWith(`${role}|`)) ?? ""
  // The date depends on the time zone of the session.
  assert.equal(
    found.replace(/\|20(?:29|30)-[^|]*\|/, "|<date>|"),
    `${role}|f|f|t|f|f|f|3|<date>|pg_monitor, ${group}`,
  )
  assert.ok(lines.some((line) => line.startsWith("postuisql|t|t|")))
  assert.ok(!lines.some((line) => line.startsWith("pg_")))
})

test("each partition is a row, and their parent is not", async () => {
  const { tables, indexes } = postgresqlAdmin.sizes
  const own = (await linesOf(tables)).filter((line) => line.startsWith("rights|"))
  same(
    own.map((line) => line.split("|")[1] ?? ""),
    ["part_1", "untouched"],
  )
  // Nobody knows how many rows there are before the first ANALYZE.
  assert.ok(own.every((line) => line.endsWith("|")))
  same(
    (await linesOf(indexes))
      .filter((line) => line.startsWith("rights|"))
      .map((line) => line.split("|").slice(1, 3).join(" of ")),
    ["part_1_id_idx of part_1"],
  )
})

test("the size of a database that the role may not connect to is not known", async () => {
  const sizeFor = async (user: string) => {
    const lines = await linesOf(postgresqlAdmin.sizes.databases, user)
    assert.ok(lines.some((line) => new RegExp(`^${db.name}\\|[\\d.]+\\|\\d+$`).test(line)))
    return lines.find((line) => line.startsWith(`${closed.name}|`))
  }
  assert.equal(await sizeFor("readonly"), `${closed.name}||`)
  assert.match((await sizeFor("postuisql")) ?? "", /\|[\d.]+\|\d+$/)
})
