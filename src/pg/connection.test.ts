// The cases the development server cannot produce, against servers that misbehave on purpose.
import assert from "node:assert/strict"
import { connect as dial, type Socket } from "node:net"
import { describe, test } from "node:test"
import {
  certificate,
  closedPort,
  listen,
  listenWithTls,
  ready,
  serverError,
  serverMessage,
  welcome,
  welcomeWithKey,
} from "../../test/helpers/servers.ts"
import { timeLimit } from "../../test/helpers/speed.ts"
import type { ConnectionTarget } from "../core/connection.ts"
import {
  ConnectionError,
  type ConnectionProblem,
  isCancelled,
  PgError,
  RefusedError,
} from "../core/errors.ts"
import { ScramServer, storedPasswords } from "./auth/testing.ts"
import { connect, parseVersion } from "./connection.ts"
import { encodeCancelRequest, encodeSslRequest } from "./protocol/encode.ts"

const password = "s3cret-é"

function target(port: number, changes: Partial<ConnectionTarget> = {}): ConnectionTarget {
  return {
    host: "127.0.0.1",
    port,
    database: "shop",
    user: "ada",
    sslMode: "disable",
    sslRootCert: null,
    readOnly: false,
    ...changes,
  }
}

/** Accepts a rejection that is a `ConnectionError`, with a message that never has the password. */
function failsWith(problem: ConnectionProblem, message: RegExp) {
  return (error: unknown) => {
    assert.ok(error instanceof ConnectionError, String(error))
    assert.equal(error.problem, problem, error.message)
    assert.match(error.message, message)
    assert.doesNotMatch(error.message, /s3cret/)
    return true
  }
}

/** Whether these bytes ask for encryption rather than for a session. */
function asksForTls(chunk: Buffer): boolean {
  return chunk.equals(encodeSslRequest())
}

/** A server that answers `replies` one by one, each time the client sends something. */
function script(...replies: (Buffer | string)[]): Promise<number> {
  return listen((socket) => {
    const left = [...replies]
    socket.on("data", () => {
      const reply = left.shift()
      if (reply !== undefined) {
        socket.write(reply)
      }
    })
  })
}

describe("reaching the server", () => {
  test("a closed port fails at once and says what to check", async () => {
    const port = await closedPort()
    const started = Date.now()
    await assert.rejects(
      connect(target(port), password, { timeoutMs: 60_000 }),
      failsWith("unreachable", new RegExp(`^127\\.0\\.0\\.1:${port} refused the connection\\.`)),
    )
    assert.ok(Date.now() - started < timeLimit(5000))
    await assert.rejects(
      connect(target(port, { host: "localhost" }), password),
      failsWith("unreachable", /^localhost:\d+ refused the connection\./),
    )
  })

  test("an unknown host is named", async () => {
    await assert.rejects(
      connect(target(5432, { host: "no-such-host.invalid" }), password),
      failsWith("unreachable", /no-such-host\.invalid/),
    )
  })

  test("a missing Unix socket is named", { skip: process.platform === "win32" }, async () => {
    await assert.rejects(
      connect(target(5432, { host: "/no/such/directory", sslMode: "verify-full" }), password),
      failsWith("unreachable", /no PostgreSQL socket at \/no\/such\/directory\/\.s\.PGSQL\.5432/),
    )
  })

  test("a server that stays silent fails after the timeout, whatever the step", async () => {
    const steps: [port: number, changes: Partial<ConnectionTarget>][] = [
      [await script(), {}],
      [await script(), { sslMode: "prefer" }],
      [await script("S"), { sslMode: "prefer" }],
      [await script("S"), { sslMode: "require" }],
      [await script("N", serverMessage("R", "\0\0\0\x03")), { sslMode: "prefer" }],
    ]
    await Promise.all(
      steps.map(async ([port, changes]) => {
        const started = Date.now()
        await assert.rejects(
          connect(target(port, changes), password, { timeoutMs: 100 }),
          failsWith("timeout", /did not answer in time/),
        )
        assert.ok(Date.now() - started < timeLimit(2000))
      }),
    )
  })

  test("giving up closes the socket", async () => {
    let closed = () => {}
    const socketClosed = new Promise<void>((resolve) => {
      closed = resolve
    })
    let reached = () => {}
    const serverReached = new Promise<void>((resolve) => {
      reached = resolve
    })
    const port = await listen((socket) => {
      socket.on("data", () => reached())
      socket.on("close", () => closed())
    })
    const abort = new AbortController()
    const attempt = assert.rejects(
      connect(target(port), password, { signal: abort.signal, timeoutMs: 0 }),
      isCancelled,
    )
    await serverReached
    abort.abort()
    await attempt
    await socketClosed
    await assert.rejects(connect(target(port), password, { signal: abort.signal }), isCancelled)
  })

  test("a server that hangs up, or is not PostgreSQL, is reported", async () => {
    const hangsUp = await listen((socket) => socket.destroy())
    for (const sslMode of ["disable", "require"] as const) {
      await assert.rejects(connect(target(hangsUp, { sslMode }), password), ConnectionError)
    }
    const web = await script("HTTP/1.1 400 Bad Request\r\n\r\n")
    for (const sslMode of ["disable", "prefer", "require"] as const) {
      await assert.rejects(
        connect(target(web, { sslMode }), password),
        failsWith("protocol", /Check the host and the port/),
      )
    }
  })
})

describe("logging in", () => {
  const cleartext = serverMessage("R", "\0\0\0\x03")

  test("a password sent without encryption gives a warning", async () => {
    let sent = ""
    const port = await listen((socket) => {
      socket.once("data", () => {
        socket.write(cleartext)
        socket.once("data", (chunk: Buffer) => {
          sent = chunk.toString("utf8", 5)
          socket.write(welcome)
          socket.once("data", () => socket.write(ready))
        })
      })
    })
    const connection = await connect(target(port), password)
    assert.equal(sent, `${password}\0`)
    assert.equal(connection.warnings.length, 1)
    assert.match(connection.warnings[0] ?? "", /password was sent without encryption/)
    assert.doesNotMatch(JSON.stringify(connection), /s3cret/)
    await connection.close()
  })

  test("a password sent with encryption gives none", async () => {
    const port = await listenWithTls(await script(cleartext, welcome, ready))
    const connection = await connect(target(port, { sslMode: "require" }), password)
    assert.equal(connection.server.encrypted, true)
    assert.deepEqual(connection.warnings, [])
    await connection.close()
  })

  test("a warning of the server is kept, and a notice is not", async () => {
    const say = (severity: string, text: string) =>
      serverMessage("N", `S${severity}\0C00000\0M${text}\0\0`)
    const port = await script(
      Buffer.concat([say("NOTICE", "hello"), say("WARNING", "collation mismatch"), welcome]),
      ready,
    )
    const connection = await connect(target(port), null)
    assert.deepEqual(connection.warnings, ["collation mismatch"])
    assert.equal(connection.server.version, "18.1")
    assert.equal(connection.server.versionNumber, 180001)
    await connection.close()
  })

  test("a login we give up is told in the terms of the core, and closes the socket", async () => {
    const attempts: [Buffer, string | null, ConnectionProblem, RegExp][] = [
      [cleartext, null, "password-missing", /asks for the password of ada/],
      [cleartext, "", "password-missing", /asks for the password of ada/],
      [serverMessage("R", "\0\0\0\x07"), password, "login", /GSSAPI/],
      [serverMessage("R", "\0\0\0\x0aOTHER\0\0"), password, "login", /OTHER/],
      [serverMessage("R", "\0\0\0\x63"), password, "protocol", /method 99/],
      [serverMessage("Z", "I"), password, "protocol", /before the end of the login/],
    ]
    for (const [reply, given, problem, message] of attempts) {
      let closed = () => {}
      const socketClosed = new Promise<void>((resolve) => {
        closed = resolve
      })
      const port = await listen((socket) => {
        socket.on("close", () => closed())
        socket.on("data", () => socket.write(reply))
      })
      await assert.rejects(connect(target(port), given), failsWith(problem, message))
      await socketClosed
    }
  })

  test("a server cannot skip its part of SCRAM", async () => {
    const scram = serverMessage("R", "\0\0\0\x0aSCRAM-SHA-256\0\0")
    for (const shortcut of [welcome, serverMessage("Z", "I")]) {
      const port = await script(scram, shortcut)
      await assert.rejects(connect(target(port), password), failsWith("protocol", /login/))
    }
  })
})

describe("sslmode prefer", () => {
  /** Offers encryption, then does `handshake`; `plain` answers those who come without it. */
  function halfEncrypted(handshake: (socket: Socket) => void, plain: Buffer): Promise<number> {
    return listen((socket) => {
      socket.once("data", (chunk: Buffer) => {
        if (asksForTls(chunk)) {
          socket.write("S")
          socket.once("data", () => handshake(socket))
        } else {
          socket.write(plain)
          socket.once("data", () => socket.write(ready))
        }
      })
    })
  }

  const failures: Record<string, (socket: Socket) => void> = {
    "hangs up": (socket) => socket.destroy(),
    "answers something else": (socket) => socket.write("not TLS at all"),
  }
  for (const [name, handshake] of Object.entries(failures)) {
    test(`connects without encryption when the server ${name}`, async () => {
      const port = await halfEncrypted(handshake, welcome)
      const connection = await connect(target(port, { sslMode: "prefer" }), password)
      assert.equal(connection.server.encrypted, false)
      assert.equal(connection.warnings.length, 1)
      assert.match(
        connection.warnings[0] ?? "",
        /^PostuiSQL connected without encryption, which sslmode=require would refuse\. The connection to 127\.0\.0\.1:\d+ could not be encrypted: [^\n]+\. Check the TLS settings of the server\.$/,
      )
      await connection.close()
      await assert.rejects(
        connect(target(port, { sslMode: "require" }), password),
        failsWith("tls", /encrypted/),
      )
    })
  }

  test("says nothing when the server has no encryption to offer", async () => {
    const connection = await connect(
      target(await script("N", welcome, ready), { sslMode: "prefer" }),
      password,
    )
    assert.equal(connection.server.encrypted, false)
    assert.deepEqual(connection.warnings, [])
    await connection.close()
  })

  test("reports the TLS error when the server also refuses to go without", async () => {
    const refusal = serverError("FATAL", "28000", "no pg_hba.conf entry, no encryption")
    const port = await halfEncrypted((socket) => socket.destroy(), refusal)
    await assert.rejects(
      connect(target(port, { sslMode: "prefer" }), password),
      failsWith("tls", /encrypted/),
    )
  })

  test("tries without encryption when the rules refuse it, but not on a wrong password", async () => {
    for (const code of ["28000", "28P01"]) {
      const encryptedServer = await listenWithTls(
        await script(serverError("FATAL", code, "refused")),
      )
      let plainAttempts = 0
      const port = await listen((socket) => {
        socket.once("data", (chunk: Buffer) => {
          if (!asksForTls(chunk)) {
            plainAttempts++
            socket.write(welcome)
            socket.once("data", () => socket.write(ready))
            return
          }
          const upstream = dial(encryptedServer, "127.0.0.1")
          upstream.on("error", () => {})
          upstream.write(chunk)
          upstream.pipe(socket)
          socket.pipe(upstream)
        })
      })
      const attempt = connect(target(port, { sslMode: "prefer" }), password)
      if (code === "28000") {
        const connection = await attempt
        assert.equal(connection.server.encrypted, false)
        assert.deepEqual(connection.warnings, [
          `PostuiSQL connected without encryption, which sslmode=require would refuse. 127.0.0.1:${port} refused the encrypted connection: refused.`,
        ])
        await connection.close()
        assert.equal(plainAttempts, 1)
      } else {
        await assert.rejects(attempt, (error) => error instanceof PgError && error.code === code)
        assert.equal(plainAttempts, 0)
      }
    }
  })
})

describe("encryption", () => {
  test("bytes added after the answer of the server are refused", async () => {
    const port = await script(Buffer.concat([Buffer.from("S"), welcome]))
    await assert.rejects(
      connect(target(port, { sslMode: "require" }), password),
      failsWith("protocol", /did not answer like a PostgreSQL server/),
    )
  })

  test("a wrong sslrootcert is reported before anything is sent", async () => {
    let reached = false
    const port = await listen(() => {
      reached = true
    })
    const missing = "/no/such/ca.crt"
    const key = certificate("server").replace(/crt$/, "key")
    for (const [sslRootCert, message] of [
      [missing, /\/no\/such\/ca\.crt cannot be read/],
      [key, /holds no certificate/],
    ] as const) {
      await assert.rejects(
        connect(target(port, { sslMode: "verify-full", sslRootCert }), password),
        failsWith("tls", message),
      )
    }
    assert.equal(reached, false)
  })
})

describe("channel binding", () => {
  const [example] = storedPasswords
  assert.ok(example)

  /** The rest of a login with SCRAM, for a server that did not choose its certificate well. */
  function scramServer(): Promise<number> {
    const offer = "\0\0\0\x0aSCRAM-SHA-256-PLUS\0SCRAM-SHA-256\0\0"
    return listen((socket) => {
      const server = new ScramServer(example?.stored ?? "")
      const steps: ((message: Buffer) => Buffer)[] = [
        () => serverMessage("R", offer),
        (message) => {
          const first = message.subarray(message.indexOf("n,,"))
          return serverMessage("R", `\0\0\0\x0b${server.challenge(first).toString("latin1")}`)
        },
        (message) => {
          const final = server.final(message.subarray(5))?.toString("latin1") ?? ""
          return Buffer.concat([serverMessage("R", `\0\0\0\x0c${final}`), welcome])
        },
        () => ready,
      ]
      socket.on("data", (message: Buffer) => {
        const step = steps.shift()
        if (step !== undefined) {
          socket.write(step(message))
        }
      })
    })
  }

  test("with a certificate that gives no hash, prefer logs in and says so", async () => {
    const port = await listenWithTls(await scramServer(), "ed25519")
    for (const [channelBinding, warnings] of [
      [undefined, 1],
      ["prefer", 1],
      ["disable", 0],
    ] as const) {
      const connection = await connect(
        target(port, { sslMode: "require", channelBinding }),
        example.password,
      )
      assert.equal(connection.server.encrypted, true)
      assert.equal(connection.warnings.length, warnings)
      assert.match(connection.warnings.join(), warnings === 0 ? /^$/ : /is not bound to the cert/)
      await connection.close()
    }
    await assert.rejects(
      connect(target(port, { sslMode: "require", channelBinding: "require" }), example.password),
      failsWith("login", /signed in a way that no login can be bound to.*No password was sent/),
    )
  })

  test("require never sends the password another way, nor goes without encryption", async () => {
    for (const request of ["\0\0\0\x03", "\0\0\0\x05salt", "\0\0\0\x0aSCRAM-SHA-256\0\0"]) {
      let answers = 0
      const plain = await listen((socket) => {
        socket.once("data", () => {
          socket.write(serverMessage("R", request))
          socket.on("data", () => answers++)
        })
      })
      const port = await listenWithTls(plain)
      await assert.rejects(
        connect(target(port, { sslMode: "prefer", channelBinding: "require" }), password),
        failsWith("login", /did not offer to bind the login to its certificate/),
      )
      assert.equal(answers, 0)
    }
  })

  test("require refuses a server that asks for nothing", async () => {
    const port = await listenWithTls(await script(welcome))
    await assert.rejects(
      connect(target(port, { sslMode: "require", channelBinding: "require" }), null),
      failsWith("login", /did not offer to bind the login/),
    )
  })

  test("require reports a failure of TLS, without a try in clear text", async () => {
    let plainAttempts = 0
    const port = await listen((socket) => {
      socket.once("data", (chunk: Buffer) => {
        if (asksForTls(chunk)) {
          socket.write("S")
          socket.once("data", () => socket.destroy())
        } else {
          plainAttempts++
          socket.destroy()
        }
      })
    })
    await assert.rejects(
      connect(target(port, { sslMode: "prefer", channelBinding: "require" }), password),
      failsWith("tls", /encrypted/),
    )
    assert.equal(plainAttempts, 0)
  })
})

describe("setting up the session", () => {
  test("a server that refuses only gives a warning", async () => {
    const refusal = Buffer.concat([serverError("ERROR", "42501", "permission denied"), ready])
    const connection = await connect(target(await script(welcome, refusal)), null)
    assert.deepEqual(connection.types, [])
    assert.equal(connection.warnings.length, 1)
    assert.match(connection.warnings[0] ?? "", /could not be read: permission denied\./)
    await connection.close()
  })

  test("a server that leaves meanwhile fails the connection", async () => {
    const port = await listen((socket) => {
      socket.once("data", () => {
        socket.write(welcome)
        socket.once("data", () => socket.destroy())
      })
    })
    await assert.rejects(connect(target(port), null), failsWith("lost", /was lost/))
  })
})

describe("an open connection", () => {
  test("ends when the server sends something unreadable", async () => {
    const port = await script(welcome, ready, serverMessage("D", "\0\x01"))
    const connection = await connect(target(port), null)
    const lost = failsWith("protocol", /cannot read/)
    await assert.rejects(connection.query("select 1"), lost)
    assert.equal(connection.closed, true)
    await assert.rejects(connection.query("select 1"), lost)
  })

  test("is lost when the socket closes without a word", async () => {
    const port = await listen((socket) => {
      socket.once("data", () => {
        socket.write(welcome)
        socket.once("data", () => {
          socket.write(ready)
          socket.once("data", () => socket.destroy())
        })
      })
    })
    const connection = await connect(target(port), null)
    await assert.rejects(
      connection.query("select 1"),
      failsWith("lost", /^The connection to the server was lost.*Try again\.$/),
    )
    assert.equal(connection.closed, true)
  })

  test("closes even when the server does not react", async () => {
    const port = await script(welcome, ready)
    const connection = await connect(target(port), null)
    const running = assert.rejects(connection.query("select 1"), failsWith("closed", /is closed/))
    const started = Date.now()
    await connection.close()
    await running
    assert.ok(Date.now() - started < timeLimit(5000))
  })
})

describe("cancelling a statement", () => {
  const cancelRequest = encodeCancelRequest(7, Buffer.from("KEY!"))
  const cancelled = Buffer.concat([serverError("ERROR", "57014", "canceling statement"), ready])

  /** Lets a call that was just made take its turn. */
  const sent = () => new Promise(setImmediate)

  /**
   * A server that never ends a statement by itself. `onCancel` gets the sockets that ask to cancel,
   * with a function that ends the statement.
   */
  function stubborn(onCancel: (socket: Socket, stop: () => void) => void): Promise<number> {
    let stop = () => {}
    return listen((socket) => {
      socket.once("data", (chunk: Buffer) => {
        if (chunk.equals(cancelRequest)) {
          onCancel(socket, stop)
          return
        }
        stop = () => socket.write(cancelled)
        socket.write(welcomeWithKey)
        socket.once("data", () => socket.write(ready))
      })
    })
  }

  test("asks again when the server ignored it", async () => {
    let requests = 0
    const port = await stubborn((socket, stop) => {
      requests++
      if (requests === 3) {
        stop()
      }
      socket.destroy()
    })
    const connection = await connect(target(port), null)
    const running = assert.rejects(connection.query("select 1"), isCancelled)
    await sent()
    await connection.cancel()
    await running
    assert.equal(requests, 3)
    await connection.close()
  })

  test("the next statement waits until the cancellation is delivered", async () => {
    let deliver = () => {}
    const port = await stubborn((socket, stop) => {
      deliver = () => socket.destroy()
      stop()
    })
    const connection = await connect(target(port), null)
    const abort = new AbortController()
    const running = connection.query("select 1", { signal: abort.signal })
    const next = connection.query("select 2", { timeoutMs: 1 })
    let nextEnded = false
    const nextCancelled = assert.rejects(next, isCancelled).then(() => {
      nextEnded = true
    })
    await sent()
    abort.abort()
    await assert.rejects(running, isCancelled)
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(nextEnded, false)
    deliver()
    await nextCancelled
    deliver()
    await connection.close()
  })

  test("closing the connection does not wait for a cancellation we gave up on", async (t) => {
    let stop = () => {}
    let asked = () => {}
    let dropped = () => {}
    const cancelling = new Promise<void>((resolve) => {
      asked = resolve
    })
    const cancelDropped = new Promise<void>((resolve) => {
      dropped = resolve
    })
    const port = await stubborn((socket, stopStatement) => {
      stop = stopStatement
      socket.on("close", () => dropped())
      asked()
    })
    const connection = await connect(target(port), null)
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const abort = new AbortController()
    const running = connection.query("select 1", { signal: abort.signal })
    const next = assert.rejects(connection.query("select 2"), failsWith("closed", /is closed/))
    await sent()
    abort.abort()
    await cancelling
    t.mock.timers.tick(5000)
    await assert.rejects(running, failsWith("timeout", /could not be cancelled/))
    t.mock.timers.reset()
    stop()
    await new Promise((resolve) => setTimeout(resolve, 50))
    await connection.close()
    await next
    await cancelDropped
  })

  /**
   * A server that encrypts the session, then gives the sockets that ask to cancel to `onCancel`.
   * `finish` ends the statement that is running, and `second` settles when it receives `select 2`.
   */
  async function encryptsOnce(
    onCancel: (socket: Socket) => void,
  ): Promise<{ port: number; finish: () => void; second: Promise<void> }> {
    let connections = 0
    let finish = () => {}
    let received = () => {}
    const second = new Promise<void>((resolve) => {
      received = resolve
    })
    const plain = await listen((socket) => {
      socket.once("data", () => {
        socket.write(welcomeWithKey)
        socket.once("data", () => {
          socket.write(ready)
          finish = () => socket.write(Buffer.concat([serverMessage("C", "SELECT 0\0"), ready]))
          socket.on("data", (chunk: Buffer) => {
            if (chunk.includes("select 2")) {
              received()
            }
          })
        })
      })
    })
    const encryptedPort = await listenWithTls(plain)
    const port = await listen((socket) => {
      connections++
      if (connections > 1) {
        onCancel(socket)
        return
      }
      const upstream = dial(encryptedPort, "127.0.0.1")
      upstream.on("error", () => {})
      upstream.pipe(socket)
      socket.pipe(upstream)
    })
    return { port, finish: () => finish(), second }
  }

  test("a cancellation that was never sent does not hold the next statement", async (t) => {
    let asked = () => {}
    const cancelling = new Promise<void>((resolve) => {
      asked = resolve
    })
    // Never says whether it can encrypt, so the client never sends the key.
    const { port, finish, second } = await encryptsOnce((socket) =>
      socket.once("data", () => asked()),
    )
    const connection = await connect(target(port, { sslMode: "prefer" }), null)
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const abort = new AbortController()
    const running = connection.query("select 1", { signal: abort.signal })
    const next = connection.query("select 2")
    await sent()
    abort.abort()
    await cancelling
    t.mock.timers.tick(5000)
    await assert.rejects(running, failsWith("timeout", /could not be cancelled/))
    t.mock.timers.reset()
    finish()
    await second
    finish()
    assert.equal((await next)[0]?.command, "SELECT 0")
    await connection.close()
  })

  test("says when the server cannot be asked, and the statement goes on", async () => {
    // Like a server that lets no other connection in: the second one gets no encryption.
    const { port, finish, second } = await encryptsOnce((socket) =>
      socket.once("data", () => socket.write("N")),
    )
    const connection = await connect(target(port, { sslMode: "prefer" }), null)
    assert.equal(connection.server.encrypted, true)
    const abort = new AbortController()
    const running = connection.query("select 1", { signal: abort.signal })
    const next = connection.query("select 2")
    const refused = failsWith("tls", /could not be cancelled and may still be running\. The server/)
    await sent()
    await assert.rejects(connection.cancel(), refused)
    await assert.rejects(connection.cancel(), refused)
    abort.abort()
    await assert.rejects(running, refused)
    assert.equal(connection.closed, false)
    finish()
    await second
    finish()
    assert.equal((await next)[0]?.command, "SELECT 0")
    await connection.close()
  })

  test("a server without a key cannot cancel", async () => {
    const connection = await connect(target(await script(welcome, ready)), null)
    const running = assert.rejects(connection.query("select 1", { timeoutMs: 1 }), RefusedError)
    await running
    await assert.rejects(connection.cancel(), RefusedError)
    await connection.close()
    await connection.cancel()
  })
})

describe("a portal", () => {
  /** The answers to Parse, Bind and Describe, for one column. */
  const opened = Buffer.concat([
    serverMessage("1", ""),
    serverMessage("2", ""),
    serverMessage("T", `\0\x01n\0${"\0".repeat(18)}`),
  ])
  const suspended = Buffer.concat([serverMessage("D", "\0\x01\0\0\0\x015"), serverMessage("s", "")])
  const ended = Buffer.concat([ready, serverMessage("3", ""), ready])
  const answer = Buffer.concat([serverMessage("C", "SELECT 0\0"), ready])

  test("an error that comes between two pages does not shift the next answers", async () => {
    // The server fails while it waits, says it is ready, then refuses the page asked meanwhile.
    const failure = Buffer.concat([
      serverError("ERROR", "57014", "statement timeout"),
      ready,
      serverError("ERROR", "34000", "portal does not exist"),
    ])
    const port = await script(welcome, ready, opened, suspended, failure, ended, answer)
    const connection = await connect(target(port), null)
    const portal = await connection.openPortal("select n", [])
    assert.deepEqual(await portal.fetch(1), { rows: [["5"]], done: false })
    await assert.rejects(portal.fetch(1), isCancelled)
    assert.equal((await connection.query("select 1"))[0]?.command, "SELECT 0")
    await connection.close()
  })

  test("a page that cannot be cancelled gives up, and the next call waits for its end", async () => {
    let suspend = () => {}
    const port = await listen((socket) => {
      const left = [welcome, ready, opened, null, ended, answer]
      socket.on("data", () => {
        const reply = left.shift() ?? null
        if (reply === null) {
          suspend = () => socket.write(suspended)
        } else {
          socket.write(reply)
        }
      })
    })
    const connection = await connect(target(port), null)
    const portal = await connection.openPortal("select n", [])
    // This server gave no key.
    await assert.rejects(portal.fetch(1, { timeoutMs: 20 }), RefusedError)
    let answered = false
    const next = connection.query("select 1").then(([result]) => {
      answered = true
      return result?.command
    })
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(answered, false)
    suspend()
    assert.equal(await next, "SELECT 0")
    await portal.close()
    await connection.close()
  })
})

test("versions are numbered as the server does", () => {
  for (const [version, number] of [
    ["18.1", 180001],
    ["14.20 (Debian 14.20-1.pgdg13+1)", 140020],
    ["19beta1", 190000],
    ["19devel", 190000],
    ["9.6.24", 90624],
    ["", 0],
  ] as const) {
    assert.equal(parseVersion(version), number)
  }
})
