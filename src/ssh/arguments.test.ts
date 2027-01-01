import assert from "node:assert/strict"
import { test } from "node:test"
import { sshArguments } from "./arguments.ts"

test("a name of the configuration only brings its name", () => {
  const server = { user: null, host: "bastion", port: null }
  const forward = { localPort: 40123, host: "db.internal", port: 5432 }
  assert.deepEqual(sshArguments(server, forward, false), [
    "-v",
    "-N",
    "-T",
    "-a",
    "-x",
    "-S",
    "none",
    "-o",
    "BatchMode=yes",
    "-o",
    "ExitOnForwardFailure=yes",
    "-o",
    "ConnectTimeout=10",
    "-o",
    "ServerAliveInterval=30",
    "-L",
    "127.0.0.1:40123:db.internal:5432",
    "--",
    "bastion",
  ])
})

test("a user, a port and IPv6 addresses are given as ssh reads them", () => {
  const server = { user: "ada@corp", host: "2001:db8::1", port: 2222 }
  const forward = { localPort: 40123, host: "2001:db8::5", port: 3306 }
  assert.deepEqual(sshArguments(server, forward, false).slice(15), [
    "-L",
    "127.0.0.1:40123:[2001:db8::5]:3306",
    "-l",
    "ada@corp",
    "-p",
    "2222",
    "--",
    "2001:db8::1",
  ])
})

test("ssh may ask its questions only when it is told so", () => {
  const server = { user: "ada", host: "bastion", port: 2222 }
  const forward = { localPort: 40123, host: "localhost", port: 5432 }
  const silent = sshArguments(server, forward, false)
  const asking = sshArguments(server, forward, true)
  assert.ok(asking.includes("BatchMode=no"))
  assert.deepEqual(
    asking.map((argument) => (argument === "BatchMode=no" ? "BatchMode=yes" : argument)),
    silent,
  )
})

test("the choice of the user about new host keys is left alone", () => {
  const server = { user: null, host: "bastion", port: null }
  const forward = { localPort: 40123, host: "localhost", port: 5432 }
  for (const asks of [true, false]) {
    assert.doesNotMatch(sshArguments(server, forward, asks).join(" "), /StrictHostKeyChecking/i)
  }
})
