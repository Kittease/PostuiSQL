// The sizes, the accounts and the grants of two versions of MySQL and two of MariaDB, beyond what
// `test/engines/admin-checks.ts` checks on the seed: accounts belong to a whole server.
import assert from "node:assert/strict"
import { test } from "node:test"
import { withSubject } from "../../../test/engines/mysql/subject.ts"
import { same } from "../../../test/helpers/connection.ts"
import { type LoginServer, onEach, useLoginServers } from "../../../test/helpers/login-servers.ts"
import type { AdminQuery } from "../../core/index.ts"
import { mysqlAdmin } from "./admin.ts"

const servers = useLoginServers((server) => {
  const history = server.version.isMariaDb ? "WITH SYSTEM VERSIONING" : ""
  server.run(`
    CREATE DATABASE shop;
    CREATE DATABASE Shop;
    CREATE DATABASE nothing;
    CREATE TABLE shop.orders (id INT PRIMARY KEY, total INT, KEY orders_total (total)) ${history};
    CREATE TABLE shop.keyless (id INT);
    CREATE TABLE Shop.orders (id INT PRIMARY KEY);
    CREATE USER ada IDENTIFIED BY 'a password of ada';
    CREATE USER Ada IDENTIFIED BY 'another password';
    GRANT PROCESS, RELOAD ON *.* TO ada;
    GRANT SELECT ON shop.* TO ada WITH GRANT OPTION;
    GRANT INSERT, UPDATE ON shop.orders TO ada;
    GRANT SELECT (total) ON shop.orders TO Ada;
    ANALYZE TABLE shop.orders, shop.keyless, Shop.orders;
  `)
})

/** The rows of a query, with a `|` between the values. */
async function linesOf(server: LoginServer, { sql, missing }: AdminQuery): Promise<string[]> {
  const lines: string[] = []
  await withSubject(server, async ({ connection }) => {
    assert.ok(sql !== null, missing)
    const [result] = await connection.query(sql)
    for (const row of result?.rows ?? []) {
      lines.push(row.map((value) => value ?? "").join("|"))
    }
  })
  return lines
}

test("what was given on the server, a database, a table and a column has a row each", () =>
  onEach(servers, async (server) => {
    const lines = await linesOf(server, mysqlAdmin.grants)
    same(
      lines.filter((line) => line.startsWith("'ada'@")),
      [
        "'ada'@'%'|database||shop||SELECT|YES",
        "'ada'@'%'|server||||PROCESS|NO",
        "'ada'@'%'|server||||RELOAD|NO",
        "'ada'@'%'|table|shop|orders||INSERT|NO",
        "'ada'@'%'|table|shop|orders||UPDATE|NO",
      ],
    )
    same(
      lines.filter((line) => line.startsWith("'Ada'@")),
      ["'Ada'@'%'|column|shop|orders|total|SELECT|NO"],
    )
  }))

test("each account has the number of its privileges on the server", () =>
  onEach(servers, async (server) => {
    const lines = await linesOf(server, mysqlAdmin.roles)
    assert.ok(lines.includes("'ada'@'%'|2|NO"), lines.join("\n"))
    assert.ok(lines.includes("'Ada'@'%'|0|NO"), lines.join("\n"))
    const root = lines.find((line) => line.startsWith("'root'@'%'|")) ?? ""
    assert.match(root, /\|[3-9]\d\|YES$/)
  }))

test("no column holds the hash of a password", () =>
  onEach(servers, async (server) => {
    const hashes = server
      .run("SELECT authentication_string FROM mysql.user WHERE user IN ('ada', 'Ada', 'root')")
      .split("\n")
      .slice(1)
      .filter((hash) => hash !== "")
    assert.ok(hashes.length >= 3, String(hashes.length))
    const { roles, grants } = mysqlAdmin
    const text = [...(await linesOf(server, roles)), ...(await linesOf(server, grants))].join("\n")
    for (const hash of hashes) {
      assert.ok(!text.includes(hash))
    }
    assert.doesNotMatch(text, /\*[0-9A-F]{40}|\$A\$|IDENTIFIED/)
  }))

test("names that only differ by their case stay apart, and an empty database is listed", () =>
  onEach(servers, async (server) => {
    const { tables, indexes, databases } = mysqlAdmin.sizes
    const page = 16_384
    same((await linesOf(server, tables)).filter((line) => /^shop\|/i.test(line)).toSorted(), [
      `Shop|orders|0.0|${page}|0|${page}|0`,
      `shop|keyless|0.0|${page}|0|${page}|0`,
      `shop|orders|0.0|${page}|${page}|${2 * page}|0`,
    ])
    // Nobody made an index on `keyless`.
    same((await linesOf(server, indexes)).filter((line) => /^shop\|/i.test(line)).toSorted(), [
      `Shop|PRIMARY|orders|0.0|${page}`,
      `shop|PRIMARY|orders|0.0|${page}`,
      `shop|orders_total|orders|0.0|${page}`,
    ])
    const found = await linesOf(server, databases)
    for (const line of [
      `Shop|0.0|${page}|0|${page}`,
      `shop|0.0|${2 * page}|${page}|${3 * page}`,
      "nothing|0.0|0|0|0",
    ]) {
      assert.ok(found.includes(line), found.join("\n"))
    }
  }))
