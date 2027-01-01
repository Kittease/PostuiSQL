// Runs statements on a read-only session, against a server that answers as a right one does, and prints
// what it received. `read-only.int.test.ts` tries to write on real servers.
import { type Connection, RefusedError } from "../../../src/core/index.ts"
import { openConnection } from "../../../src/engines/mysql/client/connection.ts"
import { mysqlDialect } from "../../../src/engines/mysql/dialect.ts"
import { MysqlError } from "../../../src/engines/mysql/errors.ts"
import { donePacket, errorPacket, startFakeMysql, textAnswer } from "../../helpers/fake-mysql.ts"

export const expected = [
  "read: SELECT 1, idle",
  "opened: in-transaction",
  "ended: idle",
  "INSERT INTO t VALUES (1): error 1792 read-only",
  "CREATE TABLE t (a INT): error 1399 read-only: CREATE cannot run here, where statements can only read: it would end the transaction that prevents writing.",
  "SET GLOBAL a = 1: refused: SET GLOBAL is refused here, where statements can only read: it changes the server. Remove it to run the rest.",
  "sent: settings, XA START 1, SELECT 1, XA END 1, XA ROLLBACK 1",
  "sent: settings, XA START 2, settings, SELECT 1, XA END 2, XA ROLLBACK 2",
  "without XA: refused: This server cannot promise that nothing is written",
]

const inTransaction = 1

/** Answers as a server does, with or without XA transactions. */
function responder(sent: string[], hasXa: boolean): (message: Buffer) => Promise<Buffer[]> {
  return async (message) => {
    const text = message.subarray(1).toString("utf8")
    if (message[0] !== 3) {
      return [donePacket(0)]
    }
    sent.push(text)
    if (text.startsWith("XA") && !hasXa) {
      return [errorPacket(1064, "42000", `You have an error near '${text}'`)]
    }
    if (text.startsWith("XA START")) {
      return [donePacket(inTransaction)]
    }
    if (text.startsWith("SET") || text.startsWith("XA")) {
      return [donePacket(0)]
    }
    if (text === "COMMIT" || text.startsWith("CREATE")) {
      return [errorPacket(1399, "XAE07", "XAER_RMFAIL: in the  ACTIVE state")]
    }
    if (text.startsWith("INSERT")) {
      return [errorPacket(1792, "25006", "Cannot execute statement in a READ ONLY transaction.")]
    }
    return textAnswer(["a"], [["1"]], inTransaction)
  }
}

/** What was sent, with the ids numbered in the order in which they came. */
function summary(sent: string[]): string {
  const ids: string[] = []
  const texts = sent.map((text) => {
    const id = /'([0-9a-f]{32})'/.exec(text)?.[1]
    if (id === undefined) {
      return text.startsWith("SET @@session.transaction_read_only = 1") ? "settings" : text
    }
    if (!ids.includes(id)) {
      ids.push(id)
    }
    return text.replace(`'${id}'`, String(ids.indexOf(id) + 1))
  })
  sent.length = 0
  return texts.join(", ")
}

function open(port: number): Promise<Connection> {
  return openConnection(
    {
      host: "localhost",
      port,
      database: "shop",
      user: "ada",
      sslMode: "disable",
      sslRootCert: null,
      readOnly: true,
    },
    "s3cret",
    { dialect: mysqlDialect, allowCleartextPassword: false, timeoutMs: 60_000 },
  )
}

function describe(error: unknown): string {
  if (error instanceof MysqlError) {
    return `error ${error.code} ${error.problem}: ${error.message}`
  }
  return error instanceof RefusedError ? `refused: ${error.message}` : String(error)
}

/** Prints what each statement gave. */
export async function run(): Promise<void> {
  const sent: string[] = []
  const server = await startFakeMysql({ respond: responder(sent, true) })
  const connection = await open(server.port)
  sent.length = 0

  const [read] = await connection.query("SELECT 1")
  console.log(`read: ${read?.command}, ${connection.transactionState}`)
  const alone = summary(sent)
  await connection.query("BEGIN; SELECT 1")
  console.log(`opened: ${connection.transactionState}`)
  await connection.query("COMMIT")
  console.log(`ended: ${connection.transactionState}`)
  // The ids of the transaction are counted from 1 again.
  const together = summary(sent).replaceAll(/(XA \w+) 1/g, "$1 2")
  for (const sql of ["INSERT INTO t VALUES (1)", "CREATE TABLE t (a INT)", "SET GLOBAL a = 1"]) {
    try {
      await connection.query(sql)
      console.log(`${sql}: ran`)
    } catch (error) {
      console.log(`${sql}: ${describe(error)}`)
    }
  }
  console.log(`sent: ${alone}`)
  console.log(`sent: ${together}`)
  await connection.close()
  server.stop()

  const other = await startFakeMysql({ respond: responder(sent, false) })
  try {
    await open(other.port)
    console.log("without XA: opened")
  } catch (error) {
    console.log(`without XA: ${describe(error)}`)
  }
  other.stop()
}
