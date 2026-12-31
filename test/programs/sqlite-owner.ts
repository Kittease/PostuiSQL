// Has a SQLite file open for sqlite-busy.ts, in another process.
import { DatabaseSync } from "node:sqlite"

interface Request {
  readonly id: number
  readonly file: string
  readonly sql: string
}

let db: DatabaseSync | null = null

function answer(request: Request) {
  const rows: (string | null)[][] = []
  try {
    db ??= new DatabaseSync(request.file)
    const statement = db.prepare(request.sql)
    statement.setReturnArrays(true)
    statement.setReadBigInts(true)
    for (const row of statement.all() as unknown as unknown[][]) {
      rows.push(row.map((value) => (value === null ? null : String(value))))
    }
    return { id: request.id, rows, error: "" }
  } catch (error) {
    return { id: request.id, rows, error: error instanceof Error ? error.message : String(error) }
  }
}

process.on("message", (request: Request) => {
  process.send?.(answer(request))
})
process.on("disconnect", () => process.exit(0))
