import assert from "node:assert/strict"
import { test } from "node:test"
import { isRunning } from "../../scripts/slots.ts"
import { readFrom, untilGone, useFakeSsh } from "../../test/helpers/tunnels.ts"
import { isCancelled } from "../core/index.ts"
import type { TunnelTarget } from "./tunnel.ts"
import { Tunnels } from "./tunnels.ts"

const server = { user: "ada", host: "bastion", port: 2222 }
const target: TunnelTarget = { server, host: "db.internal", port: 5432 }

test("two users share one ssh, which ends with the second", async (t) => {
  const { settings, ssh } = useFakeSsh(t, "open")
  const tunnels = new Tunnels(settings)
  // The second one comes while the tunnel opens, the third one once it is open.
  const [one, two] = await Promise.all([tunnels.open(target), tunnels.open({ ...target })])
  const three = await tunnels.open(target)
  const port = await one.port()
  assert.deepEqual([await two.port(), await three.port()], [port, port])
  const [pid = 0] = ssh.pids
  assert.equal(ssh.pids.length, 1)

  await one.close()
  // Giving back twice counts once.
  await one.close()
  await three.close()
  assert.equal(await readFrom(port), String(pid))
  await two.close()
  assert.ok(!isRunning(pid))
  await assert.rejects(two.port(), { problem: "closed" })

  const next = await tunnels.open(target)
  assert.equal(ssh.pids.length, 2)
  await next.close()
})

test("another database, user or port has a tunnel of its own", async (t) => {
  const { settings, ssh } = useFakeSsh(t, "open")
  const tunnels = new Tunnels(settings)
  const targets: TunnelTarget[] = [
    target,
    { ...target, host: "db2.internal" },
    { ...target, port: 5433 },
    { ...target, server: { ...server, user: null } },
    { ...target, server: { ...server, port: null } },
  ]
  const held = await Promise.all(targets.map((other) => tunnels.open(other)))
  const answers = await Promise.all(held.map(async (one) => readFrom(await one.port())))
  assert.equal(new Set(answers).size, targets.length)
  await Promise.all(held.map((one) => one.close()))
  assert.deepEqual(ssh.pids.filter(isRunning), [])
})

test("an abort ends the ssh that opens, unless another one waits for it", async (t) => {
  const { settings, ssh } = useFakeSsh(t, "slow")
  const tunnels = new Tunnels(settings)
  const [first, second] = [new AbortController(), new AbortController()]
  const one = tunnels.open(target, { signal: first.signal })
  const two = tunnels.open(target, { signal: second.signal })
  const pid = await ssh.reached(1)
  first.abort()
  await assert.rejects(one, isCancelled)
  assert.ok(isRunning(pid))
  second.abort()
  await assert.rejects(two, isCancelled)

  // This one comes before the other is gone, and does not join it.
  const three = tunnels.open(target)
  await untilGone(pid)
  await ssh.reached(2)
  ssh.letGo()
  const held = await three
  assert.equal(await readFrom(await held.port()), String(ssh.pids[1]))
  await held.close()
})

test("an abort leaves the tunnel to the one that waits for it", async (t) => {
  const { settings, ssh } = useFakeSsh(t, "slow")
  const tunnels = new Tunnels(settings)
  const abort = new AbortController()
  const one = tunnels.open(target, { signal: abort.signal })
  const two = tunnels.open(target)
  await ssh.reached(1)
  abort.abort()
  await assert.rejects(one, isCancelled)
  ssh.letGo()
  const held = await two
  assert.equal(await readFrom(await held.port()), String(ssh.pids[0]))
  await held.close()
  assert.equal(ssh.pids.length, 1)
})

test("an abort once the tunnel is open changes nothing", async (t) => {
  const { settings, ssh } = useFakeSsh(t, "open")
  const abort = new AbortController()
  const held = await new Tunnels(settings).open(target, { signal: abort.signal })
  abort.abort()
  assert.equal(await readFrom(await held.port()), String(ssh.pids[0]))
  await held.close()
})

test("a tunnel that ended opens again, once for all", async (t) => {
  const { settings, ssh } = useFakeSsh(t, "open")
  const tunnels = new Tunnels(settings)
  const one = await tunnels.open(target, { asks: true })
  const two = await tunnels.open(target)
  const [pid = 0] = ssh.pids
  process.kill(pid)
  await untilGone(pid)
  let ports: number[] = []
  while (ssh.pids.length === 1) {
    // Until the end of the process is known, the old port is given.
    await new Promise((resolve) => setTimeout(resolve, 10))
    ports = await Promise.all([one.port(), two.port()])
  }
  assert.equal(ports[0], ports[1])
  assert.equal(ssh.pids.length, 2)
  assert.equal(await readFrom(await two.port()), String(ssh.pids[1]))
  // Nobody is there to answer.
  assert.match(ssh.args[0] ?? "", /BatchMode=no/)
  assert.match(ssh.args[1] ?? "", /BatchMode=yes/)
  await one.close()
  await two.close()
  assert.deepEqual(ssh.pids.filter(isRunning), [])
})

test("a tunnel that cannot open again says why, and can be tried once more", async (t) => {
  const { settings, ssh } = useFakeSsh(t, "open,login,slow,open")
  const held = await new Tunnels(settings).open(target)
  const [pid = 0] = ssh.pids
  process.kill(pid)
  await untilGone(pid)
  while (ssh.pids.length === 1) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    await held.port().catch((error) => assert.equal(error.problem, "ssh-login"))
  }

  const abort = new AbortController()
  const again = held.port(abort.signal)
  const slow = await ssh.reached(3)
  abort.abort()
  await assert.rejects(again, isCancelled)
  await untilGone(slow)

  assert.equal(await readFrom(await held.port()), String(ssh.pids[3]))
  await held.close()
  assert.deepEqual(ssh.pids.filter(isRunning), [])
})

test("one who lets ssh ask does not stop at the failure of one who does not", async (t) => {
  const { settings, ssh } = useFakeSsh(t, "login,open")
  const tunnels = new Tunnels(settings)
  const silent = tunnels.open(target)
  const asking = tunnels.open(target, { asks: true })
  await assert.rejects(silent, { problem: "ssh-login" })
  const held = await asking
  assert.match(ssh.args[1] ?? "", /BatchMode=no/)
  await held.close()

  // Alone, it fails as the others.
  const refused = useFakeSsh(t, "login")
  await assert.rejects(new Tunnels(refused.settings).open(target, { asks: true }), {
    problem: "ssh-login",
  })
  assert.equal(refused.ssh.pids.length, 1)
})

test("the reason of the SSH server goes through", async (t) => {
  const { settings } = useFakeSsh(t, "open")
  const held = await new Tunnels(settings).open({ ...target, port: 1 })
  await readFrom(await held.port())
  assert.match((await held.refusal())?.message ?? "", /^bastion cannot reach db\.internal:1\. /)
  await held.close()
})
