// What COPY does with servers that the development server cannot imitate.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { listen, serverMessage, welcome } from "../../test/helpers/servers.ts"
import type { Connection, ConnectionTarget } from "../core/connection.ts"
import { ConnectionError, isCancelled } from "../core/errors.ts"
import { connect } from "./connection.ts"
import { encodeCopyData, encodeCopyDone } from "./protocol/encode.ts"

test("the data of a COPY is sent as it is, and its end as an empty message", () => {
  assert.equal(encodeCopyData(Buffer.from("1\té\n")).toString("latin1"), "d\0\0\0\x091\t\xc3\xa9\n")
  assert.equal(encodeCopyDone().toString("latin1"), "c\0\0\0\x04")
})

describe("with a server of our own", () => {
  const copyIn = serverMessage("G", "\0\0\0")
  const copyOut = serverMessage("H", "\0\0\0")
  const failed = (message: string) =>
    Buffer.concat([
      serverMessage("E", `SERROR\0VERROR\0C57014\0M${message}\0\0`),
      serverMessage("Z", "I"),
    ])

  /** Opens a session whose server reads `types` of messages once logged in, and answers them. */
  async function connected(
    greeting: Buffer,
    answer: (type: string) => Buffer | null,
  ): Promise<{ connection: Connection; received: string[] }> {
    const received: string[] = []
    const port = await listen((socket) => {
      let started = false
      let rest: Buffer = Buffer.alloc(0)
      socket.on("data", (chunk: Buffer) => {
        if (!started) {
          started = true
          socket.write(greeting)
          return
        }
        rest = Buffer.concat([rest, chunk])
        while (rest.length >= 5 && rest.length > rest.readInt32BE(1)) {
          const type = rest.toString("latin1", 0, 1)
          const end = 1 + rest.readInt32BE(1)
          const isSetup = type === "Q"
          rest = rest.subarray(end)
          if (isSetup) {
            socket.write(serverMessage("Z", "I"))
            continue
          }
          received.push(type)
          const reply = answer(type)
          if (reply !== null) {
            socket.write(reply)
          }
        }
      })
    })
    const target: ConnectionTarget = {
      host: "127.0.0.1",
      port,
      database: "shop",
      user: "ada",
      sslMode: "disable",
      sslRootCert: null,
      readOnly: false,
    }
    return { connection: await connect(target, "ada"), received }
  }

  /** Data that never ends, and never comes after its first piece. */
  async function* stuck(reached: () => void): AsyncGenerator<Buffer, void, undefined> {
    yield Buffer.from("1\n")
    reached()
    await new Promise<void>(() => {})
  }

  test("a cancelled COPY FROM needs no other connection: CopyFail is enough", async () => {
    // This server gives no key to cancel with.
    const { connection, received } = await connected(welcome, (type) =>
      type === "H" ? copyIn : type === "f" ? failed("COPY from stdin failed") : null,
    )
    const abort = new AbortController()
    const data = stuck(() => abort.abort())
    await assert.rejects(
      async () => connection.copyIn?.("COPY a FROM STDIN", data, { signal: abort.signal }),
      isCancelled,
    )
    assert.deepEqual(received, ["P", "B", "E", "H", "d", "f", "S"])
    await connection.close()
  })

  test("a COPY TO that the server cannot cancel says so, and its data is dropped", async () => {
    const { connection } = await connected(welcome, (type) =>
      type === "S" ? Buffer.concat([copyOut, serverMessage("d", "1\n")]) : null,
    )
    const abort = new AbortController()
    const copy = await connection.copyOut?.("COPY a TO STDOUT", { signal: abort.signal })
    assert.ok(copy !== undefined)
    abort.abort()
    await assert.rejects(async () => {
      for await (const _piece of copy) {
        assert.fail("The data was given.")
      }
    }, /does not let a statement be cancelled/)
    await connection.close()
  })

  test("a connection that drops in the middle fails both ways, and nobody waits", async () => {
    // A message that makes no sense ends the connection, as a drop does.
    const nonsense = Buffer.from("HTTP/1.1 400", "latin1")
    const lost = (error: unknown) => error instanceof ConnectionError

    const out = await connected(welcome, (type) =>
      type === "S" ? Buffer.concat([copyOut, nonsense]) : null,
    )
    await assert.rejects(async () => {
      const copy = await out.connection.copyOut?.("COPY a TO STDOUT")
      for await (const _piece of copy ?? []) {
        assert.fail("There is no data.")
      }
    }, lost)
    assert.equal(out.connection.closed, true)

    const into = await connected(welcome, (type) =>
      type === "H" ? copyIn : type === "d" ? nonsense : null,
    )
    const data = stuck(() => {})
    await assert.rejects(async () => into.connection.copyIn?.("COPY a FROM STDIN", data), lost)
    assert.equal(into.connection.closed, true)
  })
})
