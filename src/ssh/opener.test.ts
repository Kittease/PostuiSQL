import assert from "node:assert/strict"
import { test } from "node:test"
import { useFakeSsh } from "../../test/helpers/tunnels.ts"
import type { ConnectionTarget } from "../core/index.ts"
import { createTunnelOpener } from "./opener.ts"

const target: ConnectionTarget = {
  host: "db.internal",
  port: 5432,
  database: "shop",
  user: "someone",
  sslMode: "prefer",
  sslRootCert: null,
  readOnly: false,
  ssh: "ada@bastion:2222",
}

test("a target is reached through its SSH server, and two targets there share the tunnel", async (t) => {
  const { settings, ssh } = useFakeSsh(t, "open")
  const open = createTunnelOpener(settings)
  const one = await open(target, {})
  const two = await open({ ...target, database: "other", user: "else" }, {})
  assert.equal(ssh.args.length, 1)
  assert.match(ssh.args[0] ?? "", /-L 127\.0\.0\.1:\d+:db\.internal:5432 /)
  for (const part of ["ada", "bastion", "2222"]) {
    assert.ok(ssh.args[0]?.includes(part), part)
  }
  assert.ok(!ssh.args[0]?.includes("someone"))
  assert.equal(await one.port(), await two.port())
  await one.close()
  await two.close()
})

test("a target that no tunnel can reach starts nothing", async (t) => {
  const { settings, ssh } = useFakeSsh(t, "open")
  const open = createTunnelOpener(settings)
  const wrong: readonly Partial<ConnectionTarget>[] = [
    { ssh: "-oProxyCommand=touch" },
    { ssh: "" },
    { host: "/tmp" },
    { host: "db internal" },
  ]
  for (const part of wrong) {
    await assert.rejects(open({ ...target, ...part }, {}), {
      name: "ConnectionError",
      problem: "unreachable",
      message: /^No tunnel can lead to .+ Check the host and the SSH server of the profile\.$/,
    })
  }
  assert.deepEqual(ssh.pids, [])
})
