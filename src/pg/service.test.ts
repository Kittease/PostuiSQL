import assert from "node:assert/strict"
import { test } from "node:test"
import { listen } from "../../test/helpers/servers.ts"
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

test("the target says where to connect, and the environment only adds to it", async () => {
  let startup = ""
  const port = await listen((socket) => {
    socket.on("data", (chunk) => {
      startup += chunk.toString("latin1")
      socket.destroy()
    })
  })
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
  const parameters = startup.split("\0")
  const sent = (name: string) => parameters[parameters.findIndex((p) => p.endsWith(name)) + 1]
  assert.equal(sent("user"), "ada")
  assert.equal(sent("database"), "shop")
  assert.equal(sent("application_name"), "nightly")
  assert.equal(sent("options"), "-c search_path=sales")
  assert.equal(sent("default_transaction_read_only"), "on")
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
  assert.ok(performance.now() - started < timeLimit(5000))
})

test("PGSSLROOTCERT applies when the target names no authorities", async () => {
  const service = createConnectionService(system({ PGSSLROOTCERT: "/missing/ca.pem" }))
  await assert.rejects(service.connect(target(1, { sslMode: "verify-ca" }), null), /ca\.pem/)
  await assert.rejects(
    service.connect(target(1, { sslMode: "verify-ca", sslRootCert: "/own/root.pem" }), null),
    /own\/root\.pem/,
  )
})
