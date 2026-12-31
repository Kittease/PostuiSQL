// Logs in with each plugin, runs statements in both ways, cancels and loses connections.
import { createHash } from "node:crypto"
import type { Client } from "./client.ts"
import { signWithPassword } from "./ed25519.ts"
import { signWithSeed } from "./login.ts"
import { capability } from "./packets.ts"
import { firstValue, isMariaDb, open, report, runAll, userPassword } from "./server.ts"

const typedColumns: readonly [name: string, type: string, value: string][] = [
  ["yes", "TINYINT(1)", "1"],
  ["tiny", "TINYINT", "-5"],
  ["small", "SMALLINT UNSIGNED", "65535"],
  ["medium", "MEDIUMINT", "-8388608"],
  ["whole", "INT", "-2147483648"],
  ["filled", "INT(6) ZEROFILL", "42"],
  ["big", "BIGINT UNSIGNED", "18446744073709551615"],
  ["exact", "DECIMAL(20,5)", "123456789012345.6789"],
  ["single", "FLOAT", "1234567.8"],
  ["third", "FLOAT", "0.333333333"],
  ["twice", "DOUBLE", "0.1"],
  ["huge", "DOUBLE", "1.5e300"],
  ["bits", "BIT(10)", "b'1000000001'"],
  ["day", "DATE", "'2026-12-31'"],
  ["zero", "DATE", "'0000-00-00'"],
  ["moment", "DATETIME(3)", "'2026-12-31 23:59:58.123'"],
  ["midnight", "DATETIME", "'2026-12-31 00:00:00'"],
  ["stamp", "TIMESTAMP", "'2026-12-31 12:00:00'"],
  ["span", "TIME(2)", "'-838:59:58.99'"],
  ["nothing", "TIME", "'00:00:00'"],
  ["born", "YEAR", "1999"],
  ["code", "CHAR(5)", "'ab'"],
  ["name", "VARCHAR(20)", "'été 🐬'"],
  ["blob", "BLOB", "x'00ff'"],
  ["fixed", "BINARY(3)", "x'01'"],
  ["choice", "ENUM('a','b')", "'b'"],
  ["choices", "SET('a','b')", "'a,b'"],
  ["document", "JSON", `'{"b": [1, 2.50], "a": null}'`],
  ["place", "POINT", "ST_GeomFromText('POINT(1 2)')"],
  ["missing", "INT", "NULL"],
]

async function logins(): Promise<void> {
  const root = await open()
  const { version, plugin, capabilities, mariadbCapabilities } = root.greeting
  console.log(`version in the greeting: ${version}`)
  console.log(`default plugin: ${plugin}`)
  console.log(
    `capabilities: ${capabilities.toString(16)}, MariaDB ${mariadbCapabilities.toString(16)}`,
  )
  console.log(`offers TLS: ${(capabilities & capability.tls) !== 0}, ${root.encryption}`)

  const plugins: readonly [user: string, definition: string][] = isMariaDb
    ? [
        ["native", `IDENTIFIED VIA mysql_native_password USING PASSWORD('${userPassword}')`],
        ["ed", `IDENTIFIED VIA ed25519 USING PASSWORD('${userPassword}')`],
        [
          "either",
          `IDENTIFIED VIA ed25519 USING PASSWORD('x') OR mysql_native_password USING PASSWORD('${userPassword}')`,
        ],
        ["parsec", `IDENTIFIED VIA parsec USING PASSWORD('${userPassword}')`],
        ["empty", "IDENTIFIED BY ''"],
        ["tls", `IDENTIFIED BY '${userPassword}' REQUIRE SSL`],
      ]
    : [
        ["sha2", `IDENTIFIED WITH caching_sha2_password BY '${userPassword}'`],
        ["native", `IDENTIFIED WITH mysql_native_password BY '${userPassword}'`],
        ["sha256", `IDENTIFIED WITH sha256_password BY '${userPassword}'`],
        ["empty", "IDENTIFIED BY ''"],
        ["tls", `IDENTIFIED BY '${userPassword}' REQUIRE SSL`],
      ]
  if (isMariaDb) {
    for (const library of ["auth_ed25519", "auth_parsec"]) {
      await report(`install ${library}`, async () => {
        await root.query(`INSTALL SONAME '${library}'`)
        return "done"
      })
    }
  }
  const enter = async (
    user: string,
    tls: "off" | "any" | "authority" | "verify",
    typed: string,
  ) => {
    const client = await open({ user, password: typed, tls })
    const name = await firstValue(client, "SELECT CURRENT_USER()")
    client.close()
    return `${name} by ${client.steps.join(", ")} ${client.encryption}`
  }
  for (const [user, definition] of plugins) {
    await report(`account ${user}`, async () => {
      await root.query(`DROP USER IF EXISTS '${user}'@'%'`)
      await root.query(`CREATE USER '${user}'@'%' ${definition}`)
      return "created"
    })
    const typed = user === "empty" ? "" : userPassword
    await report(`  ${user} with TLS`, () => enter(user, "any", typed))
    await report(`  ${user} again`, () => enter(user, "any", typed))
    if (user === "sha2") {
      await root.query("FLUSH PRIVILEGES")
    }
    await report(`  ${user} without TLS`, () => enter(user, "off", typed))
    await report(`  ${user} again`, () => enter(user, "off", typed))
    await report(`  ${user} with a wrong password`, () => enter(user, "any", "wrong"))
  }
  const known = isMariaDb ? "native" : "sha2"
  await report("certificate of the authority", () => enter(known, "authority", userPassword))
  await report("certificate and host", () => enter(known, "verify", userPassword))
  await report("certificate of another authority", async () => {
    await open({ tls: "authority", authority: process.env.SPIKE_OTHER_CA ?? "" })
    return "accepted"
  })
  await report("no such database", async () => {
    await open({ database: "nowhere" })
    return "opened"
  })
  root.close()
}

/** The signatures of MariaDB are the standard ones when the password is the seed. */
async function signatures(): Promise<void> {
  const message = createHash("sha256").update("message").digest()
  let same = 0
  const started = performance.now()
  for (let index = 0; index < 20; index++) {
    const seed = createHash("sha256").update(`seed ${index}`).digest()
    if (signWithPassword(seed, message).equals(signWithSeed(seed, message))) {
      same += 1
    }
  }
  const each = (performance.now() - started) / 20
  console.log(`own Ed25519 equal to crypto.sign: ${same} of 20`)
  console.error(`one signature takes ${each.toFixed(1)} ms`)
}

async function statements(): Promise<void> {
  const client = await open()
  await runAll(client, [
    "DROP DATABASE IF EXISTS wire",
    "CREATE DATABASE wire CHARACTER SET utf8mb4",
    "USE wire",
    "SET time_zone = '+00:00', sql_mode = ''",
    `CREATE TABLE typed (${typedColumns.map(([name, type]) => `\`${name}\` ${type} NULL`).join(", ")})`,
    `INSERT INTO typed VALUES (${typedColumns.map(([, , value]) => value).join(", ")})`,
    "CREATE TABLE people (id INT PRIMARY KEY, name VARCHAR(50), age INT)",
    "INSERT INTO people VALUES (1, 'Ada', 36), (2, 'Bob', NULL), (3, 'Cy', 7)",
    "CREATE VIEW adults AS SELECT id AS number, name FROM people WHERE age > 18",
    "CREATE PROCEDURE two() BEGIN SELECT 1 AS a; SELECT 2 AS b, 3 AS c; END",
  ])
  const [text] = await client.query("SELECT * FROM typed")
  const [binary] = await client.execute("SELECT * FROM typed", [])
  for (const [index, [name, type]] of typedColumns.entries()) {
    const asText = text?.rows[0]?.[index] ?? "NULL"
    const asBinary = binary?.rows[0]?.[index] ?? "NULL"
    const column = text?.columns[index]
    const code = `type ${column?.type} charset ${column?.charset} ${column?.extended}`.trimEnd()
    const difference = asText === asBinary ? "" : `, prepared ${asBinary}`
    console.log(`${name} ${type}: ${asText}${difference} (${code})`)
  }

  const show = async (title: string, sql: string, values: (string | null)[]) => {
    await report(title, async () => {
      const results = await client.execute(sql, values)
      return results
        .map((result) => `${JSON.stringify(result.rows)} affected ${result.affectedRows}`)
        .join(" then ")
    })
  }
  await show("parameters", "SELECT name FROM people WHERE id = ? OR name = ?", ["1", "Bob"])
  await show("quotes in a parameter", "SELECT ? AS v", ["'; DROP TABLE people; --"])
  await show("null-safe comparison", "SELECT id FROM people WHERE age <=> ?", [null])
  await show("LIMIT ? as text", "SELECT id FROM people ORDER BY id LIMIT ?", ["2"])
  await show("bigint as text", "SELECT big FROM typed WHERE big = ?", ["18446744073709551615"])
  await show("decimal as text", "SELECT exact FROM typed WHERE exact = ?", ["123456789012345.6789"])
  await show("float as text", "SELECT third FROM typed WHERE third = ?", ["0.3333333"])
  await show("json as text", "UPDATE typed SET document = ?", ['{"k": "é"}'])
  await show("json compared", "SELECT document FROM typed WHERE document = ?", ['{"k": "é"}'])
  await show("json compared, cast", "SELECT 1 FROM typed WHERE document = CAST(? AS JSON)", [
    '{"k": "é"}',
  ])
  await show("update that changes nothing", "UPDATE people SET name = ? WHERE id = ?", ["Ada", "1"])
  await show("update that finds nothing", "UPDATE people SET name = ? WHERE id = ?", ["Ada", "9"])
  await show("procedure with two results", "CALL two()", [])

  await report("two statements in one text", async () => {
    await client.query("SELECT 1; SELECT 2")
    return "both ran"
  })
  const several = await open({ multiStatements: true })
  await report("two statements, when we allow it", async () => {
    const results = await several.query("SELECT 1; SELECT 2")
    return `${results.length} results`
  })
  several.close()
  await report("error", async () => {
    await client.query("SELECT * FROM wire.missing")
    return "no error"
  })
  await report("syntax error", async () => {
    await client.query("SELECT 1 +\n  FROM people")
    return "no error"
  })
  await report("after an error", () => firstValue(client, "SELECT 'usable'"))

  const origins = async (title: string, sql: string) => {
    const [result] = await client.query(sql)
    const texts = result?.columns.map(
      ({ name, schema, originalTable, originalName, flags }) =>
        `${name} <- ${schema}.${originalTable}.${originalName}${(flags & 2) === 0 ? "" : " key"}`,
    )
    console.log(`${title}: ${texts?.join("; ")}`)
  }
  await origins(
    "origin, join",
    "SELECT p.id AS x, q.name, p.age + 1 FROM people p JOIN people q USING (id)",
  )
  await origins("origin, view", "SELECT * FROM adults")
  await origins("origin, subquery", "SELECT * FROM (SELECT * FROM people) AS q WHERE id > 1")
  await origins("origin, subquery with limit", "SELECT * FROM (SELECT * FROM people LIMIT 2) AS q")
  await origins("origin, union", "SELECT id FROM people UNION SELECT id FROM people")

  await report("pages of a cursor", async () => {
    const pages: number[] = []
    await client.pages("SELECT id, name FROM people ORDER BY id", 2, (rows) => pages.push(rows))
    return pages.join(", ")
  })
  await report("a value of 17 MB", async () => {
    const long = await firstValue(client, "SELECT REPEAT('x', 17000000)")
    return `${long.length} characters`
  })
  await report("a parameter of 17 MB", async () => {
    const [result] = await client.execute("SELECT LENGTH(?)", ["y".repeat(17_000_000)])
    return `${result?.rows[0]?.[0]} characters`
  })
  client.close()
}

const slowQuery =
  "SELECT COUNT(*) FROM information_schema.COLLATIONS a, information_schema.COLLATIONS b, information_schema.COLLATIONS c, information_schema.COLLATIONS d WHERE a.ID + b.ID + c.ID + d.ID = -1"

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

async function cancelling(): Promise<void> {
  const client = await open()
  const helper = await open()
  const kill = async (sql: string, how: string): Promise<string> => {
    const started = performance.now()
    const running = client.query(sql).then(
      (results) => `answered ${results[0]?.rows[0]?.[0]}`,
      (error: unknown) => (error instanceof Error ? error.message : "unknown"),
    )
    await wait(1000)
    await helper.query(`${how} ${client.greeting.threadId}`)
    const answer = await running
    return `${answer}${performance.now() - started < 10_000 ? "" : ", but late"}`
  }
  await report("cancelled SLEEP", () => kill("SELECT SLEEP(60)", "KILL QUERY"))
  await report("cancelled count", () => kill(slowQuery, "KILL QUERY"))
  await report("after a cancellation", () => firstValue(client, "SELECT 'usable'"))
  await helper.query(`KILL QUERY ${client.greeting.threadId}`)
  await report("cancelled while idle, then", () => firstValue(client, "SELECT 'usable'"))
  await report("limit of time", async () => {
    await client.query(
      isMariaDb ? "SET SESSION max_statement_time = 1" : "SET SESSION max_execution_time = 1000",
    )
    return firstValue(client, slowQuery)
  })
  await report("killed while running", () => kill("SELECT SLEEP(60)", "KILL"))
  await report("statement on a dead connection", () => firstValue(client, "SELECT 1"))

  const idle = await open()
  await idle.query("SET SESSION wait_timeout = 1")
  await report("idle for too long", () => idle.farewell())
  await report("then", () => firstValue(idle, "SELECT 1"))
  const killed = await open()
  await helper.query(`KILL ${killed.greeting.threadId}`)
  await report("killed while idle", () => killed.farewell())
  helper.close()
}

async function countPeople(client: Client): Promise<void> {
  const rows = Number(await firstValue(client, "SELECT COUNT(*) FROM wire.people"))
  console.log(`rows left after the parameter with quotes: ${rows}`)
}

export async function wire(): Promise<void> {
  await signatures()
  await logins()
  await statements()
  await cancelling()
  const client = await open()
  await countPeople(client)
  client.close()
}
