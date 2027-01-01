// Uses a SQLite file while its process is busy, for test/engines/sqlite/process.test.ts:
//
//   sqlite-connection.ts measure [seconds]   how long the program pauses, and how long a stop takes
//   sqlite-connection.ts exit                ends with process.exit while a statement runs
//   sqlite-connection.ts wait                runs a statement until someone stops it
//   sqlite-connection.ts late                the same, and a SIGINT ends its process before reaching it
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { removeFolder } from "../../src/config/disk.ts"
import type { Connection } from "../../src/core/connection.ts"
import { runningOwners } from "../../src/engines/sqlite/owner-process.ts"
import { createConnectionService } from "../../src/engines/sqlite/service.ts"
import "../helpers/whole-runtime.ts"

const [mode = "measure", seconds = "1"] = process.argv.slice(2)
const folder = mkdtempSync(join(tmpdir(), "postuisql-sqlite-"))

function slow(count: number): string {
  return `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n LIMIT ${count}) SELECT count(*), sum(i % 7) FROM n`
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** The longest time between two turns of a timer of 10 ms while `work` runs, and how long it took. */
async function pauseDuring(work: () => Promise<unknown>) {
  let last = performance.now()
  let pause = 0
  const timer = setInterval(() => {
    const now = performance.now()
    pause = Math.max(pause, now - last)
    last = now
  }, 10)
  const start = performance.now()
  await work()
  const took = performance.now() - start
  clearInterval(timer)
  return { pause: Math.round(pause), took: Math.round(took) }
}

async function timeOf(work: () => Promise<unknown>): Promise<number> {
  const start = performance.now()
  await work()
  return performance.now() - start
}

async function measure(connection: Connection): Promise<void> {
  const sample = await timeOf(() => connection.query(slow(2_000_000)))
  const count = Math.round((Number(seconds) * 1000 * 2_000_000) / sample)
  const { pause, took } = await pauseDuring(() => connection.query(slow(count)))
  const page = `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n LIMIT 100000) SELECT i, 'name of the row ' || i, i / 3.0 FROM n`
  const rows = await pauseDuring(() => connection.query(page))

  const running = connection.query(slow(1_000_000_000)).catch(() => {})
  await wait(200)
  const cancel = await timeOf(async () => {
    await connection.cancel()
    await running
  })
  const next = await timeOf(() => connection.query("SELECT 1"))
  await connection.close()
  const left = runningOwners().length
  const report = { took, pause, rows, cancel: Math.round(cancel), next: Math.round(next), left }
  console.log(JSON.stringify(report))
}

const file = join(folder, "busy.db")
writeFileSync(file, "")
const connection = await createConnectionService().connect(
  {
    host: "",
    port: 0,
    database: file,
    user: "",
    sslMode: "disable",
    sslRootCert: null,
    readOnly: false,
    engine: "sqlite",
  },
  null,
)
if (mode === "measure") {
  await measure(connection)
  removeFolder(folder)
} else {
  const running = connection.query(slow(2_000_000_000))
  await wait(200)
  console.log(JSON.stringify({ folder, owner: runningOwners()[0] }))
  if (mode === "exit") {
    process.exit(0)
  }
  if (mode === "late") {
    process.kill(runningOwners()[0] ?? 0, "SIGINT")
    setTimeout(() => process.kill(process.pid, "SIGINT"), 50)
  }
  await running
}
