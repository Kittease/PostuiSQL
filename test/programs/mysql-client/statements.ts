// Runs statements against a server that answers as a right one does, and prints what came of them:
// values in both forms, pages, notices, a cancellation and a transaction.
import { isCancelled, type Portal, type ResultSet } from "../../../src/core/index.ts"
import { openConnection } from "../../../src/engines/mysql/client/connection.ts"
import { mysqlDialect } from "../../../src/engines/mysql/dialect.ts"
import { MysqlError } from "../../../src/engines/mysql/errors.ts"
import {
  columnPacket,
  donePacket,
  endPacket,
  errorPacket,
  okPacket,
  startFakeMysql,
  textAnswer,
  textBytes,
} from "../../helpers/fake-mysql.ts"

export const expected = [
  "values: -2, 65535, -3, 18446744073709551615, 0.1, 2026-12-31, 2026-12-31 10:20:30.456, -49:20:30, 101, \\x00ff, é 🐬, null",
  "bound: 3 values, tag SELECT 1",
  "first page: 1 2, done: false, command: null",
  "second page: 3, done: true, command: SELECT 3",
  "after the end: , done: true, command: SELECT 3",
  "warned: 2 rows, WARNING 1292 Truncated",
  'wrong value: RefusedError: $1: "abc" is not a valid integer. Write a whole number, such as 42.',
  "stopped: cancelled",
  "after it: 1",
  "transaction: 5 rows, state in-transaction, then idle",
  "constraint: error 1062 constraint",
  "sent: 2: KILL QUERY 7",
]

const unsigned = 0x20
const binary = 63

/** A statement with a parameter for each type, then a column for each packet. */
function prepared(id: number, types: readonly number[], columns: readonly Buffer[]): Buffer[] {
  const counts = [columns.length, 0, types.length, 0]
  return [
    Buffer.from([0, id, 0, 0, 0, ...counts, 0, 0, 0]),
    ...types.map((type) => columnPacket("?", type)),
    ...columns,
  ]
}

const valueColumns: readonly Buffer[] = [
  columnPacket("tiny", 1),
  columnPacket("short", 2, unsigned),
  columnPacket("long", 3),
  columnPacket("big", 8, unsigned),
  columnPacket("double", 5),
  columnPacket("date", 10),
  columnPacket("dateTime", 12),
  columnPacket("time", 11),
  columnPacket("bit", 16),
  columnPacket("bytes", 252, 0, binary),
  columnPacket("text", 253),
  columnPacket("nothing", 253),
]

/** `columnPacket` has no decimals and a length of 255: these columns need their own. */
function shaped(packet: Buffer, length: number, decimals: number): Buffer {
  const changed = Buffer.from(packet)
  changed.writeUInt32LE(length, changed.length - 10)
  changed.writeUInt8(decimals, changed.length - 3)
  return changed
}

function valueRow(): Buffer {
  const double = Buffer.alloc(8)
  double.writeDoubleLE(0.1, 0)
  return Buffer.concat([
    // The first byte, then a bit for each column after two others: the twelfth is NULL.
    Buffer.from([0, 0, 0b00100000]),
    Buffer.from([0xfe]),
    Buffer.from([0xff, 0xff]),
    Buffer.from([0xfd, 0xff, 0xff, 0xff]),
    Buffer.alloc(8, 0xff),
    double,
    Buffer.from([4, 0xea, 7, 12, 31]),
    Buffer.from([11, 0xea, 7, 12, 31, 10, 20, 30, 0x40, 0xf5, 6, 0]),
    Buffer.from([8, 1, 2, 0, 0, 0, 1, 20, 30]),
    Buffer.from([1, 5]),
    Buffer.from([2, 0, 0xff]),
    textBytes("é 🐬"),
  ])
}

const numberRow = (value: number) => Buffer.from([0, 0, value, 0, 0, 0])

/** Answers as the statements of `run` need. `stop` settles when the server is asked to stop one. */
function responder(sent: string[]): (message: Buffer, client: number) => Promise<Buffer[]> {
  let stop = () => {}
  const stopped = new Promise<void>((resolve) => {
    stop = resolve
  })
  let pages = 0
  const shapes = valueColumns.map((packet, index) => {
    switch (index) {
      case 4:
        // As many decimals as the value needs.
        return shaped(packet, 22, 31)
      case 6:
        return shaped(packet, 23, 3)
      case 8:
        return shaped(packet, 3, 0)
      default:
        return packet
    }
  })
  return async (message, client) => {
    const text = message.subarray(1).toString("utf8")
    const id = message.length > 4 ? message.readUInt8(1) : 0
    switch (message[0]) {
      case 0x16:
        if (text.startsWith("SELECT values")) {
          return prepared(1, [253, 253, 253], shapes)
        }
        return text.startsWith("SELECT pages")
          ? prepared(2, [], [columnPacket("n", 3)])
          : prepared(3, [8], [])
      case 0x17:
        return id === 1
          ? [Buffer.from([shapes.length]), ...shapes, valueRow(), endPacket(2)]
          : [Buffer.from([1]), columnPacket("n", 3), endPacket(0x42)]
      case 0x1c:
        pages += 1
        return pages === 1
          ? [numberRow(1), numberRow(2), endPacket(0x42)]
          : [numberRow(3), endPacket(0x82)]
      case 0x0e:
        return [donePacket(1)]
      case 0x03:
        break
      default:
        return []
    }
    if (text.includes("sql_mode") || text.startsWith("SELECT CONCAT_WS")) {
      return text.startsWith("SET") ? [okPacket] : textAnswer(["setting"], [["one"]])
    }
    sent.push(`${client}: ${text}`)
    switch (text) {
      case "SELECT slow":
        await stopped
        // As MySQL does for SLEEP: no error says that it was stopped.
        return textAnswer(["slept"], [["1"]])
      case "SELECT warned":
        return [
          Buffer.from([1]),
          columnPacket("a", 253),
          textBytes("0"),
          textBytes("0"),
          endPacket(2, 1),
        ]
      case "SHOW WARNINGS":
        return textAnswer(["Level", "Code", "Message"], [["Warning", "1292", "Truncated"]])
      case "START TRANSACTION":
        return [donePacket(3)]
      case "DELETE FROM things":
        return [donePacket(3, 5)]
      case "INSERT INTO things VALUES (1)":
        return [errorPacket(1062, "23000", "Duplicate entry '1' for key 'things.PRIMARY'")]
      case "COMMIT":
      case "ROLLBACK":
        return [donePacket(2)]
      default:
        if (text.startsWith("KILL")) {
          stop()
          return [okPacket]
        }
        return textAnswer(["a"], [["1"]])
    }
  }
}

async function page(name: string, portal: Portal): Promise<void> {
  const { rows, done } = await portal.fetch(2)
  const values = rows.map((row) => String(row[0])).join(" ")
  console.log(`${name}: ${values}, done: ${done}, command: ${portal.command}`)
}

/** Prints what each statement gave. */
export async function run(): Promise<void> {
  const sent: string[] = []
  const server = await startFakeMysql({ respond: responder(sent) })
  const { port } = server
  const connection = await openConnection(
    {
      host: "localhost",
      port,
      database: "shop",
      user: "ada",
      sslMode: "disable",
      sslRootCert: null,
      readOnly: false,
    },
    "s3cret",
    { dialect: mysqlDialect, allowCleartextPassword: false, timeoutMs: 60_000 },
  )

  const echo = await connection.execute("SELECT values ?, ?, ?", ["a", null, "é 🐬"])
  console.log(`values: ${(echo.rows[0] ?? []).map(String).join(", ")}`)
  console.log(`bound: 3 values, tag ${echo.command}`)
  console.log(echo.fields.map(({ name, typeOid }) => `${name} ${typeOid}`).join(", "))

  const portal = await connection.openPortal("SELECT pages", [])
  await page("first page", portal)
  await page("second page", portal)
  await page("after the end", portal)
  await portal.close()

  const describe = ({ rows, notices }: ResultSet) =>
    `${rows.length} rows, ${notices.map((n) => `${n.severity} ${n.code} ${n.message}`).join("; ")}`
  const [warned] = await connection.query("SELECT warned")
  console.log(`warned: ${warned === undefined ? "nothing" : describe(warned)}`)

  try {
    await connection.execute("DELETE FROM things WHERE id = ?", ["abc"])
  } catch (error) {
    console.log(`wrong value: ${String(error)}`)
  }

  try {
    await connection.query("SELECT slow", { timeoutMs: 50 })
    console.log("stopped: no")
  } catch (error) {
    console.log(`stopped: ${isCancelled(error) ? "cancelled" : String(error)}`)
  }
  const [next] = await connection.query("SELECT next")
  console.log(`after it: ${next?.rows[0]?.[0]}`)

  let state = ""
  const count = await connection.transaction(async (transaction) => {
    const { rowCount } = await transaction.execute("DELETE FROM things", [])
    state = connection.transactionState
    return rowCount
  })
  console.log(`transaction: ${count} rows, state ${state}, then ${connection.transactionState}`)
  try {
    await connection.transaction((transaction) =>
      transaction.query("INSERT INTO things VALUES (1)"),
    )
  } catch (error) {
    console.log(
      `constraint: ${error instanceof MysqlError ? `error ${error.code} ${error.problem}` : String(error)}`,
    )
  }
  await connection.close()
  for (const statement of sent) {
    console.log(`sent: ${statement}`)
  }
  server.stop()
}
