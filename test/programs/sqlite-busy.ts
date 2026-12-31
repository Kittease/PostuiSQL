// Is the interface blocked while SQLite works? A trial for TSQL-147, that nothing in src/ uses.
// It measures a slow statement here and in another process: sqlite-busy.ts [seconds it takes]
// Not in a thread: it cannot be stopped, and scriptc 0.6.0 links none for the glibc of Debian 11.
import { fork } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import "../helpers/whole-runtime.ts"

interface Answer {
  readonly id: number
  readonly rows: (string | null)[][]
  readonly error: string
}

/** The process that has the file open. */
interface Owner {
  readonly send: (id: number, sql: string) => void
  /** Stops it whatever it does, and resolves when it is gone. */
  readonly stop: () => Promise<void>
}

interface Measure {
  readonly took: number
  /** The longest time between two turns of a timer of 10 ms: the interface is blocked meanwhile. */
  readonly pause: number
}

const seconds = Number(process.argv[2] ?? "2")
const directory = mkdtempSync(join(tmpdir(), "postuisql-sqlite-"))
const file = join(directory, "busy.db")
const numbers = (count: number): string =>
  `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n LIMIT ${count})`
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function measure(name: string, work: () => Promise<string>): Promise<Measure> {
  let last = performance.now()
  let pause = 0
  const timer = setInterval(() => {
    const now = performance.now()
    pause = Math.max(pause, now - last)
    last = now
  }, 10)
  await wait(50)
  const start = performance.now()
  const said = await work()
  const took = performance.now() - start
  await wait(50)
  clearInterval(timer)
  console.log(`${name}: ${took.toFixed(1)} ms, longest pause ${pause.toFixed(1)} ms ${said}`)
  return { took, pause }
}

const waiting = new Map<number, (answer: Answer) => void>()
let lastId = 0

function receive(answer: Answer): void {
  waiting.get(answer.id)?.(answer)
  waiting.delete(answer.id)
}

function ask(owner: Owner, sql: string): Promise<Answer> {
  lastId++
  const id = lastId
  return new Promise((resolve) => {
    waiting.set(id, resolve)
    owner.send(id, sql)
  })
}

function openProcess(): Owner {
  const child = fork(new URL("./sqlite-owner.ts", import.meta.url))
  child.on("message", (answer: Answer) => receive(answer))
  const gone = new Promise<void>((resolve) => child.on("exit", () => resolve()))
  return {
    send: (id, sql) => {
      child.send({ id, file, sql })
    },
    stop: async () => {
      child.kill("SIGKILL")
      await gone
    },
  }
}

async function tryProcess(slow: string) {
  let owner = openProcess()
  await measure("process, start and first answer", async () => {
    await owner.stop()
    owner = openProcess()
    return (await ask(owner, "SELECT 1")).error
  })
  await measure("process, 1,000 small statements", async () => {
    for (let id = 1; id <= 1000; id++) {
      await ask(owner, `SELECT * FROM t WHERE id = ${id}`)
    }
    return ""
  })
  for (const count of [500, 5000, 100_000]) {
    await measure(`process, ${count} rows in one answer`, async () => {
      const { rows, error } = await ask(owner, `SELECT * FROM t LIMIT ${count}`)
      return rows.length === count ? "" : `WRONG: ${rows.length} rows ${error}`
    })
  }
  const working = await measure(
    "process, slow statement",
    async () => (await ask(owner, slow)).error,
  )
  void ask(owner, slow)
  await wait(200)
  const stopping = await measure("process, stopped in the slow statement", async () => {
    await owner.stop()
    return ""
  })

  // Again, in a transaction that changed more than the cache holds: a part is in the file already.
  owner = openProcess()
  await ask(owner, "BEGIN IMMEDIATE")
  await ask(owner, "UPDATE t SET name = 'lost ' || name")
  void ask(owner, slow)
  await wait(200)
  await owner.stop()
  const journal = existsSync(`${file}-journal`)
  let readOnly = "reads"
  if (journal) {
    const reader = new DatabaseSync(file, { readOnly: true })
    try {
      reader.prepare("SELECT count(*) FROM t").all()
    } catch (error) {
      readOnly = messageOf(error)
    } finally {
      // Windows deletes no file that is open.
      reader.close()
    }
  }
  owner = openProcess()
  const lost = await ask(owner, "SELECT count(*) FROM t WHERE name LIKE 'lost%'")
  const check = await ask(owner, "PRAGMA integrity_check")
  await owner.stop()
  console.log(`process, stopped in a transaction: journal left ${journal}, read-only: ${readOnly}`)
  return {
    slow: working.took,
    pause: working.pause,
    stop: stopping.took,
    lost: lost.error || String(lost.rows[0]?.[0]),
    check: check.error || String(check.rows[0]?.[0]),
  }
}

/**
 * What the runtime does with a name outside of ASCII, which is not about SQLite: on Windows,
 * scriptc 0.6.0 calls functions that read names in the code page of the system.
 */
function tryNames(): void {
  const folder = mkdtempSync(join(tmpdir(), "postuisql-names-"))
  const step = (name: string, work: () => void) => {
    let error = ""
    try {
      work()
    } catch (caught) {
      error = messageOf(caught)
    }
    console.log(`names, ${name}: ${JSON.stringify(readdirSync(folder))} ${error}`)
  }
  step("mkdirSync é", () => mkdirSync(join(folder, "é")))
  step("mkdirSync à/b, recursive", () => mkdirSync(join(folder, "à", "b"), { recursive: true }))
  step("writeFileSync ü", () => writeFileSync(join(folder, "ü"), ""))
  step("rmSync ü, force", () => rmSync(join(folder, "ü"), { force: true }))
  for (const [index, name] of readdirSync(folder).entries()) {
    renameSync(join(folder, name), join(folder, `${index}`))
  }
  rmSync(folder, { recursive: true, force: true })
}

tryNames()
const db = new DatabaseSync(file)
db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT, amount REAL)")
db.exec(`INSERT INTO t ${numbers(200_000)} SELECT i, 'name of the row ' || i, i / 3.0 FROM n`)
const start = performance.now()
db.prepare(`${numbers(1_000_000)} SELECT count(*), sum(i % 7) FROM n`).all()
const count = Math.round((seconds * 1e9) / (performance.now() - start))
const slow = `${numbers(count)} SELECT count(*), sum(i % 7) FROM n`

await measure("here, slow statement", async () => {
  db.prepare(slow).all()
  return ""
})
for (const [name, sql] of [
  ["1,000,000 rows", `${numbers(1_000_000)} SELECT i FROM n`],
  ["slow statement of one row", slow],
] as const) {
  await measure(`here, 8 ms at a time, ${name}`, async () => {
    let from = performance.now()
    for (const _ of db.prepare(sql).iterate()) {
      if (performance.now() - from > 8) {
        await wait(0)
        from = performance.now()
      }
    }
    return ""
  })
}
db.close()
const result = await tryProcess(slow)
// It fails on Windows if a process that was stopped still had the file open.
rmSync(directory, { recursive: true, force: true, maxRetries: 10 })
console.log(JSON.stringify(result))
process.exit(0)
