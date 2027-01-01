import assert from "node:assert/strict"
import { test } from "node:test"
import { listen, ready, welcome } from "../../test/helpers/servers.ts"
import { timeLimit } from "../../test/helpers/speed.ts"
import type { ConnectionTarget } from "../core/connection.ts"
import { ConnectionError } from "../core/errors.ts"
import type { System } from "./params.ts"
import { createConnectionService } from "./service.ts"

function system(env: Record<string, string>): System {
  return { platform: "linux", env, homeDirectory: "/home/ada" }
}

function target(port: number, changes: Partial<ConnectionTarget> = {}): ConnectionTarget {
  return {
    host: "127.0.0.1",
    port,
    database: "shop",
    user: "ada",
    sslMode: "disable",
    sslRootCert: null,
    readOnly: true,
    ...changes,
  }
}

/** Starts a server that hangs up. `sent` gives what it received for a start-up parameter. */
async function listenOnce() {
  let startup = ""
  const port = await listen((socket) => {
    socket.on("data", (chunk) => {
      startup += chunk.toString("latin1")
      socket.destroy()
    })
  })
  const sent = (name: string) => {
    const parameters = startup.split("\0")
    return parameters[parameters.findIndex((p) => p.endsWith(name)) + 1]
  }
  return { port, sent }
}

test("the target says where to connect, and the environment only adds to it", async () => {
  const { port, sent } = await listenOnce()
  const service = createConnectionService(
    system({
      PGHOST: "elsewhere.invalid",
      PGPORT: "1",
      PGDATABASE: "other",
      PGUSER: "eve",
      PGSSLMODE: "verify-full",
      PGAPPNAME: "nightly",
      PGOPTIONS: "-c search_path=sales",
    }),
  )
  await assert.rejects(service.connect(target(port), null), ConnectionError)
  assert.equal(sent("user"), "ada")
  assert.equal(sent("database"), "shop")
  assert.equal(sent("application_name"), "nightly")
  assert.equal(sent("options"), "-c search_path=sales")
  assert.equal(sent("default_transaction_read_only"), "on")
})

test("the connection keeps the SSH server of its target, for another database of it", async () => {
  const port = await listen((socket) => {
    socket.once("data", () => {
      socket.write(welcome)
      socket.on("data", () => socket.write(ready))
    })
  })
  const service = createConnectionService(system({}))
  const wanted = target(port, { readOnly: false, ssh: "ada@bastion" })
  const connection = await service.connect(wanted, null)
  assert.equal(connection.target.ssh, "ada@bastion")
  assert.equal(connection.target.host, wanted.host)
  await connection.close()
})

test("the options of the call win over the environment", async () => {
  const { port, sent } = await listenOnce()
  const service = createConnectionService(
    system({ PGAPPNAME: "nightly", PGOPTIONS: "-c search_path=sales" }),
  )
  const options = { applicationName: "from-url", serverOptions: "-c geqo=off" }
  await assert.rejects(service.connect(target(port), null, options), ConnectionError)
  assert.equal(sent("application_name"), "from-url")
  assert.equal(sent("options"), "-c geqo=off")
})

test("PGCONNECT_TIMEOUT limits the wait, unless the caller does", async () => {
  const port = await listen(() => {})
  const timesOut = (error: unknown) =>
    error instanceof ConnectionError && error.problem === "timeout"
  await assert.rejects(
    createConnectionService(system({ PGCONNECT_TIMEOUT: "1" })).connect(target(port), null),
    timesOut,
  )
  const started = performance.now()
  await assert.rejects(
    createConnectionService(system({ PGCONNECT_TIMEOUT: "60" })).connect(target(port), null, {
      timeoutMs: 20,
    }),
    timesOut,
  )
  // Far below the 60 seconds of the variable, on a busy machine too.
  assert.ok(performance.now() - started < timeLimit(2000))
})

test("PGSSLROOTCERT applies when the target names no authorities", async () => {
  const service = createConnectionService(system({ PGSSLROOTCERT: "/missing/ca.pem" }))
  await assert.rejects(service.connect(target(1, { sslMode: "verify-ca" }), null), /ca\.pem/)
  await assert.rejects(
    service.connect(target(1, { sslMode: "verify-ca", sslRootCert: "/own/root.pem" }), null),
    /own\/root\.pem/,
  )
})
