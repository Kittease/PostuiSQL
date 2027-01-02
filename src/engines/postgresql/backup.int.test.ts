// Makes real backups, with the programs of PostgreSQL of this machine, and restores them. They only read
// the private copy of the seed, and are written in a folder of the test.
// `test/connection-native.int.test.ts` compiles this file and runs it again as a native executable.
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after, describe, test } from "node:test"
import { dropDatabase, psql } from "../../../scripts/database.ts"
import { connectionsTo, errorOf, patient, same } from "../../../test/helpers/connection.ts"
import { createTestDatabase, otherSessions } from "../../../test/helpers/db.ts"
import { certificate, listen } from "../../../test/helpers/servers.ts"
import { tlsServerUser, useTlsServer } from "../../../test/helpers/tls-server.ts"
import { runBackupTool } from "../../config/backup-tool.ts"
import type { BackupPlan, Connection, ConnectionTarget } from "../../core/index.ts"
import { connect } from "../../pg/connection.ts"
import { encodeSslRequest } from "../../pg/protocol/encode.ts"
import { checkBackup, connectionVariables, createBackupService } from "./backup.ts"

const db = createTestDatabase()
const { targetWith, withConnection } = connectionsTo(db)
const tls = useTlsServer()

const folder = mkdtempSync(join(tmpdir(), "postuisql-"))
after(() => rmSync(folder, { recursive: true, force: true }))

const password = "postuisql"
const backups = createBackupService()

function prepare(connection: Connection, schemas: readonly string[] = []): Promise<BackupPlan> {
  return backups.prepare(connection, { kind: "complete", schemas, tool: null })
}

/** Backs up what a target leads to, and returns the path of the file and the program. */
async function backUp(
  target: ConnectionTarget,
  name: string,
  schemas: readonly string[] = [],
): Promise<{ path: string; tool: string }> {
  const path = join(folder, name)
  let tool = ""
  await withConnection(target, async (connection) => {
    const plan = await prepare(connection, schemas)
    tool = plan.tool ?? ""
    await backups.write(plan, password, path)
  })
  return { path, tool }
}

/** An empty database, dropped after the tests. Its name must need no quotes, or have them. */
function emptyDatabase(name: string): string {
  after(() => dropDatabase(`"${name}"`))
  psql("postgres", `CREATE DATABASE "${name}" TEMPLATE template0`)
  return name
}

/** Runs a program of PostgreSQL on a database, and returns what it writes. */
async function runOn(program: string, database: string, args: readonly string[]): Promise<string> {
  const written: Buffer[] = []
  await runBackupTool({
    program,
    args,
    variables: connectionVariables(targetWith({ database })),
    password: { variable: "PGPASSWORD", value: password },
    folder,
    onOutput: (chunk) => {
      written.push(chunk)
    },
  })
  return Buffer.concat(written).toString("utf8")
}

/** Restores a backup in a new database, and returns its name. */
async function restore(
  { path, tool }: { path: string; tool: string },
  name: string,
): Promise<string> {
  const database = emptyDatabase(name)
  const program = join(dirname(tool), "pg_restore")
  await runOn(program, database, ["--exit-on-error", `--dbname=${database}`, path])
  return database
}

/** The definitions of a database, without what changes at each run. */
async function definitionsOf(tool: string, database: string): Promise<string> {
  const lines = (await runOn(tool, database, ["--schema-only"])).split("\n")
  // The development server writes the option `pg_attver` by itself, with other values in each database.
  const changes = /^\\(?:un)?restrict |\(pg_attver=\d+\);$/
  return lines.filter((line) => !changes.test(line)).join("\n")
}

/** How many rows each table has, and a sum of all their values. */
function rowsOf(database: string): string {
  return psql(
    database,
    `SELECT format('SELECT %L, count(*), sum(hashtextextended(t::text, 0)) FROM %s t', c.oid::regclass, c.oid::regclass)
     FROM pg_class c
     WHERE relkind IN ('r', 'm') AND relnamespace NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)
       AND relnamespace::regnamespace::text !~ '^pg_toast'
     ORDER BY c.oid::regclass::text
     \\gexec`,
  )
}

/** Waits until a `pg_dump` waits for a lock in the test database. */
async function waitForLock(): Promise<void> {
  const waiting = `SELECT count(*) FROM ${otherSessions}
    AND application_name = 'pg_dump' AND wait_event_type = 'Lock'`
  while (db.psql(waiting) !== "1") {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 50)
    })
  }
}

test("the seed comes back whole in an empty database, and takes new rows", async () => {
  const backup = await backUp(targetWith(), "seed é.dump")
  const restored = await restore(backup, `${db.name}_restored`)

  const rows = rowsOf(db.name)
  assert.match(rows, /^audit\.events\|1000000\|/m)
  assert.equal(rowsOf(restored), rows)
  const definitions = await definitionsOf(backup.tool, db.name)
  assert.match(definitions, /CREATE TABLE public\.orders/)
  assert.equal(await definitionsOf(backup.tool, restored), definitions)

  const last = Number(db.psql("SELECT max(id) FROM public.orders"))
  const added = psql(
    restored,
    `INSERT INTO public.orders (customer_id, total)
     SELECT min(id), 1 FROM public.customers RETURNING id`,
  )
  assert.equal(added, String(last + 1))
})

test("a read-only profile can be backed up, and a database whose name looks like a connection string", async () => {
  const name = emptyDatabase(`${db.name} host=x`)
  const inUrl = encodeURIComponent(name)
  psql(inUrl, "CREATE TABLE notes (label text); INSERT INTO notes VALUES ('kept')")
  const backup = await backUp(targetWith({ database: name, readOnly: true }), "odd name.dump")
  const restored = await restore(backup, `${db.name}_odd`)
  assert.equal(psql(restored, "SELECT label FROM notes"), "kept")
})

test("only the schemas that were asked for are saved, by their exact names", async () => {
  const database = emptyDatabase(`${db.name}_schemas`)
  psql(
    database,
    `CREATE SCHEMA "We""ird.*"; CREATE TABLE "We""ird.*".a (id int);
     CREATE SCHEMA "We""ird.x"; CREATE TABLE "We""ird.x".b (id int);
     CREATE SCHEMA other; CREATE TABLE other.c (id int)`,
  )
  const target = targetWith({ database })
  const backup = await backUp(target, "schemas.dump", ['We"ird.*', "other"])
  const restored = await restore(backup, `${db.name}_schemas_restored`)
  const tables = `SELECT string_agg(relname, ' ' ORDER BY relname)
    FROM pg_class WHERE relkind = 'r' AND relname IN ('a', 'b', 'c')`
  assert.equal(psql(restored, tables), "a c")

  const error = await errorOf(backUp(target, "missing.dump", ["other", "othe"]))
  assert.match(String(error), /no matching schemas were found for pattern ""othe""/)
})

test("what others write meanwhile is all in the backup, or all out", async () => {
  const database = `${db.name}_moment`
  db.psql("CREATE TABLE first_notes (id int); CREATE TABLE last_notes (id int)")
  db.psql("INSERT INTO first_notes VALUES (1); INSERT INTO last_notes VALUES (1)")
  let made: Promise<{ path: string; tool: string }> | null = null
  await withConnection(targetWith(), async (writer) => {
    await writer.query("BEGIN; LOCK TABLE last_notes; INSERT INTO first_notes VALUES (2)")
    made = backUp(targetWith(), "moment.dump")
    // The backup has its moment, and has read no row yet.
    await waitForLock()
    db.psql("INSERT INTO first_notes VALUES (3)")
    await writer.query("INSERT INTO last_notes VALUES (2); COMMIT")
  })
  assert.ok(made !== null)
  const restored = await restore(await made, database)
  const notes = `SELECT 'first', id FROM first_notes
    UNION ALL SELECT 'last', id FROM last_notes ORDER BY 1, 2`
  assert.equal(psql(restored, notes), "first|1\nlast|1")
  assert.equal(db.psql(notes), "first|1\nfirst|2\nfirst|3\nlast|1\nlast|2")
})

test("a table that stays locked ends the backup, and leaves nothing", async () => {
  const hurried = createBackupService(300)
  const kept = join(folder, "locked")
  mkdirSync(kept)
  await withConnection(targetWith(), async (other) => {
    await other.query("BEGIN; LOCK TABLE public.orders")
    await withConnection(targetWith(), async (connection) => {
      const error = await errorOf(
        hurried.write(await prepare(connection), password, join(kept, "shop.dump")),
      )
      assert.match(
        String(error),
        /LOCK TABLE [\s\S]*\npg_dump failed with the code 1\.\nA table stayed locked for too long\. /,
      )
    })
    await other.query("ROLLBACK")
  })
  same(readdirSync(kept), [])
})

test("a file that was cut or damaged is refused", async () => {
  const { path, tool } = await backUp(targetWith(), "checked.dump")
  const whole = readFileSync(path)
  const target = targetWith()
  await checkBackup(target, tool, path)

  const broken = join(folder, "broken.dump")
  for (const length of [0, 3, 1000, Math.floor(whole.length / 2), whole.length - 1]) {
    writeFileSync(broken, whole.subarray(0, length))
    const error = await errorOf(checkBackup(target, tool, broken))
    assert.match(String(error), /pg_restore failed with the code 1\.$/, `cut at ${length}`)
  }
  // Among the rows, which are compressed.
  for (const place of [0.3, 0.5, 0.7]) {
    const changed = Buffer.from(whole)
    const at = Math.floor(whole.length * place)
    changed[at] = (changed[at] ?? 0) ^ 1
    writeFileSync(broken, changed)
    const error = await errorOf(checkBackup(target, tool, broken))
    assert.match(String(error), /pg_restore failed with the code 1\.$/, `a wrong byte at ${at}`)
  }
})

describe("with a profile that requires encryption", () => {
  /** A plan for a target that our own client could not connect to. */
  async function planFor(target: ConnectionTarget): Promise<BackupPlan> {
    let plan: BackupPlan | null = null
    await withConnection(targetWith(), async (connection) => {
      plan = await prepare(connection)
    })
    assert.ok(plan !== null)
    const { kind, madeBy, tool, schemas, extension, warnings }: BackupPlan = plan
    return { target, kind, madeBy, tool, schemas, extension, warnings }
  }

  test("nothing is sent to a server without it", async () => {
    const received: Buffer[] = []
    const port = await listen((socket) => {
      socket.on("data", (chunk: Buffer) => {
        received.push(chunk)
        socket.write("N")
      })
    })
    for (const sslMode of ["require", "verify-full"] as const) {
      received.length = 0
      const plan = await planFor(targetWith({ port, sslMode, sslRootCert: certificate("ca") }))
      const error = await errorOf(backups.write(plan, password, join(folder, "plain.dump")))
      assert.match(String(error), /server does not support SSL/)
      const request = encodeSslRequest()
      const sent = Buffer.concat(received)
      assert.ok(sent.length > 0)
      // It can try each address of the host.
      for (let at = 0; at < sent.length; at += request.length) {
        same(sent.subarray(at, at + request.length).toString("hex"), request.toString("hex"))
      }
    }
  })

  test("the certificate is checked, and the password is that of the profile", async () => {
    const { user, database } = tlsServerUser
    const target: ConnectionTarget = {
      host: "localhost",
      port: tls.port,
      database,
      user,
      sslMode: "verify-full",
      sslRootCert: certificate("ca"),
      readOnly: false,
      channelBinding: "require",
    }
    const connection = await connect(target, tlsServerUser.password, patient)
    try {
      const plan = await prepare(connection)
      const path = join(folder, "tls.dump")
      await backups.write(plan, tlsServerUser.password, path)
      await checkBackup(target, plan.tool ?? "", path)

      const other = await planFor({
        host: target.host,
        port: target.port,
        database,
        user,
        sslMode: "verify-ca",
        sslRootCert: certificate("self-signed"),
        readOnly: false,
      })
      const wrong = join(folder, "wrong.dump")
      const error = await errorOf(backups.write(other, tlsServerUser.password, wrong))
      assert.match(String(error), /certificate verify failed/)
      const refused = await errorOf(backups.write(plan, "pässword of nobody", wrong))
      assert.match(String(refused), /password authentication failed/)
      assert.doesNotMatch(String(refused), /nobody/)
    } finally {
      await connection.close()
    }
  })
})
