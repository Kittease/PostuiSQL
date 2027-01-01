import assert from "node:assert/strict"
import { createServer } from "node:net"
import { type TestContext, test } from "node:test"
import { isRunning } from "../../scripts/slots.ts"
import { readFrom, until, untilGone, useFakeSsh } from "../../test/helpers/tunnels.ts"
import { ConnectionError, isCancelled } from "../core/index.ts"
import { openTunnel, systemSsh, type TunnelTarget } from "./tunnel.ts"

const server = { user: null, host: "bastion", port: null }
const target: TunnelTarget = { server, host: "db.internal", port: 5432 }
const never = new AbortController().signal

/** Takes a port of this machine, until the end of the test. */
async function takePort(t: TestContext): Promise<number> {
  const other = createServer((client) => client.end("another program"))
  t.after(() => other.close())
  await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve))
  const address = other.address()
  assert.ok(address !== null && typeof address === "object")
  return address.port
}

test("a tunnel leads to the SSH server, and ends", async (t) => {
  const { settings, ssh } = useFakeSsh(t, "open")
  const tunnel = await openTunnel(target, false, never, settings)
  const [pid = 0] = ssh.pids
  assert.equal(await readFrom(tunnel.port), String(pid))
  assert.match(
    ssh.args[0] ?? "",
    new RegExp(`BatchMode=yes .*-L 127\\.0\\.0\\.1:${tunnel.port}:db\\.internal:5432 -- bastion$`),
  )
  assert.equal(tunnel.ended, false)
  await tunnel.end()
  assert.equal(tunnel.ended, true)
  assert.ok(!isRunning(pid))
  await tunnel.end()
})

test("a tunnel is ready after the line that follows its port, not after the one of a jump", async (t) => {
  const { settings, ssh } = useFakeSsh(t, "slow")
  let isReady = false
  const opening = openTunnel(target, false, never, settings).then((tunnel) => {
    isReady = true
    return tunnel
  })
  await ssh.reached(1)
  // Long enough to read the two lines that say nothing yet.
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(isReady, false)
  ssh.letGo()
  const tunnel = await opening
  assert.equal(await readFrom(tunnel.port), String(ssh.pids[0]))
  await tunnel.end()
})

test("a port that another program took is replaced, twice", async (t) => {
  const taken = await takePort(t)
  const ports = [taken, taken]
  const findPort = async () => ports.shift() ?? (await systemSsh.findPort())
  const { settings, ssh } = useFakeSsh(t, "open", { findPort })
  const tunnel = await openTunnel(target, false, never, settings)
  assert.notEqual(tunnel.port, taken)
  assert.equal(ssh.pids.length, 3)
  assert.equal(await readFrom(tunnel.port), String(ssh.pids[2]))
  await tunnel.end()
})

test("the third port that is taken is the last one", async (t) => {
  const taken = await takePort(t)
  const { settings, ssh } = useFakeSsh(t, "open", { findPort: async () => taken })
  await assert.rejects(openTunnel(target, false, never, settings), {
    problem: "unreachable",
    message:
      /^ssh could not open the tunnel through bastion: Could not request local forwarding\. /,
  })
  assert.equal(ssh.pids.length, 3)
})

test("another reason to fail is told at once", async (t) => {
  const { settings, ssh } = useFakeSsh(t, "login")
  await assert.rejects(openTunnel(target, false, never, settings), {
    problem: "ssh-login",
    message: /^bastion refused the login\. /,
  })
  assert.equal(ssh.pids.length, 1)
})

test("there may be no ssh", async () => {
  const settings = { ...systemSsh, command: ["postuisql-has-no-such-program"] }
  await assert.rejects(openTunnel(target, false, never, settings), {
    problem: "unreachable",
    message: /^The ssh program was not found\. /,
  })
})

test("an ssh that does not open the tunnel in time is ended", async (t) => {
  const { settings, ssh } = useFakeSsh(t, "silent", { limitMs: 1500 })
  await assert.rejects(openTunnel(target, false, never, settings), {
    problem: "timeout",
    message:
      "bastion did not open the tunnel in 1.5 seconds. Check its address, its port and your network.",
  })
  for (const pid of ssh.pids) {
    await untilGone(pid)
  }
})

test("an ssh that asks its questions has no limit of time", async (t) => {
  const { settings, ssh } = useFakeSsh(t, "slow", { limitMs: 1 })
  const opening = openTunnel(target, true, never, settings)
  await ssh.reached(1)
  ssh.letGo()
  const tunnel = await opening
  assert.match(ssh.args[0] ?? "", /BatchMode=no/)
  await tunnel.end()
})

test("an abort ends ssh", async (t) => {
  const { settings, ssh } = useFakeSsh(t, "silent")
  const abort = new AbortController()
  const opening = openTunnel(target, false, abort.signal, settings)
  const pid = await ssh.reached(1)
  abort.abort()
  await assert.rejects(opening, isCancelled)
  await untilGone(pid)
})

test("an abort before the start starts nothing", async (t) => {
  const { settings, ssh } = useFakeSsh(t, "open")
  await assert.rejects(openTunnel(target, false, AbortSignal.abort(), settings), isCancelled)
  const abort = new AbortController()
  const findPort = async () => {
    abort.abort()
    return 1
  }
  await assert.rejects(
    openTunnel(target, false, abort.signal, { ...settings, findPort }),
    isCancelled,
  )
  assert.deepEqual(ssh.pids, [])
})

test("an ssh that does not end when it is asked to is killed", {
  skip: process.platform === "win32" && "Windows has no such signal",
}, async (t) => {
  const { settings, ssh } = useFakeSsh(t, "deaf")
  const tunnel = await openTunnel(target, false, never, settings)
  await tunnel.end()
  assert.ok(!isRunning(ssh.pids[0] ?? 0))
})

test("a tunnel knows that ssh ended by itself", async (t) => {
  const { settings, ssh } = useFakeSsh(t, "open")
  const tunnel = await openTunnel(target, false, never, settings)
  process.kill(ssh.pids[0] ?? 0)
  await until("the tunnel ended", () => tunnel.ended)
})

test("the reason of the SSH server is told for the connection that it refused", async (t) => {
  const { settings } = useFakeSsh(t, "open")
  const closed = await openTunnel({ ...target, port: 1 }, false, never, settings)
  assert.equal(await closed.refusal(), null)
  assert.equal(await readFrom(closed.port), "")
  const error = await closed.refusal()
  assert.ok(error instanceof ConnectionError)
  assert.match(error.message, /^bastion cannot reach db\.internal:1\. /)
  await closed.end()

  const open = await openTunnel(target, false, never, settings)
  await readFrom(open.port)
  assert.equal(await open.refusal(), null)
  await open.end()
})
