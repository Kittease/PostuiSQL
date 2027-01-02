import assert from "node:assert/strict"
import { test } from "node:test"
import type { Route } from "./connection.ts"
import { ConnectionError, isCancelled, PgError } from "./errors.ts"
import { reasonOf } from "./route.ts"

const reason = new ConnectionError("unreachable", "bastion cannot reach db.internal:5432.")
const closed = new ConnectionError("unreachable", "The server closed the connection.")

/** A route that gives this reason, and counts how often it was asked. */
function routeWith(refusal: ConnectionError | null): { route: Route; asked: () => number } {
  let count = 0
  const route: Route = {
    port: async () => 1,
    refusal: async () => {
      count++
      return refusal
    },
  }
  return { route, asked: () => count }
}

test("the reason of the route replaces that of a connection that closes", async () => {
  const { route } = routeWith(reason)
  assert.equal(await reasonOf(closed, route, undefined), reason)
  const lost = new ConnectionError("lost", "The server closed the connection.")
  assert.equal(await reasonOf(lost, route, undefined), reason)
})

test("the reason of the client stays when the route knows nothing", async () => {
  const { route, asked } = routeWith(null)
  assert.equal(await reasonOf(closed, route, undefined), closed)
  assert.equal(asked(), 1)
  assert.equal(await reasonOf(closed, { port: async () => 1 }, undefined), closed)
  assert.equal(await reasonOf(closed, undefined, undefined), closed)
})

test("the route is not asked when the server answered", async () => {
  const { route, asked } = routeWith(reason)
  const refused = new PgError({ severity: "FATAL", code: "28P01", message: "wrong password" })
  const tls = new ConnectionError("tls", "The certificate was made for another host.")
  for (const error of [refused, tls, new Error("other")]) {
    assert.equal(await reasonOf(error, route, undefined), error)
  }
  assert.equal(asked(), 0)
})

test("an abort does not wait for the route", async () => {
  const route: Route = { port: async () => 1, refusal: () => new Promise(() => {}) }
  const abort = new AbortController()
  const asking = reasonOf(closed, route, abort.signal)
  abort.abort()
  await assert.rejects(asking, isCancelled)
})
