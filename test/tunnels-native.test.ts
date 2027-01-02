// The tunnels seen from outside: what they do with Node and as a native executable, and that no `ssh`
// outlives the program. Another program takes the place of `ssh`.
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, describe, type TestContext, test } from "node:test"
import { fileURLToPath } from "node:url"
import { buildLimit } from "../scripts/limits.ts"
import { isRunning } from "../scripts/slots.ts"
import { endProcess } from "./helpers/processes.ts"
import { timeLimit } from "./helpers/speed.ts"
import { fakeSsh, untilGone } from "./helpers/tunnels.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const program = join("test", "programs", "tunnels.ts")
const directory = mkdtempSync(join(tmpdir(), "postuisql-tunnels-"))
const executable = join(directory, "tunnels.exe")
const isWindows = process.platform === "win32"

/**
 * In the place of `ssh` for the signals, as Node forgets which ones it was told to ignore. It opens no
 * port: nobody connects.
 */
const shell = join(directory, "ssh.sh")
const shellScript = `echo "$$" >> "$2/starts"
while [ "$1" != -L ]; do shift; done
port=\${2#127.0.0.1:}
echo "debug1: Local forwarding listening on 127.0.0.1 port \${port%%:*}." >&2
echo "debug1: Entering interactive session." >&2
exec sleep 600
`

/** It only catches a hang. */
const limitMs = 180_000

before(() => {
  writeFileSync(shell, shellScript)
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ["scripts/build.ts", program, executable],
    { cwd: root, encoding: "utf8", timeout: buildLimit(300_000) },
  )
  assert.equal(status, 0, stdout + stderr)
  assert.doesNotMatch(stdout + stderr, /defer|warning/)
})

after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 10 }))

const ways = [
  ["Node", process.execPath, [program]],
  ["the native executable", executable, []],
] as const

test("tunnels do the same natively as with Node", () => {
  const [node, native] = ways.map(([, command, args]) => {
    const folder = mkdtempSync(join(directory, "compare-"))
    const all = [...args, "compare", folder, ...fakeSsh]
    const options = { cwd: root, encoding: "utf8", timeout: limitMs } as const
    const { status, stdout, stderr } = spawnSync(command, all, options)
    return { status, stdout, stderr }
  })
  assert.deepEqual(node, {
    status: 0,
    stdout: `shared: true, 1 ssh
after the first close: ssh 1
after its end: ssh 2
left: 0
after the last close: closed
a closed port: closed
unreachable: bastion cannot reach db.internal:1. The host and the port are those that the SSH server sees.
taken twice: ssh 3
ssh-login: bastion refused the login. Run \`ssh bastion\` once in a terminal to see what it asks, or add your key to the agent with \`ssh-add\`.
unreachable: The ssh program was not found. Install OpenSSH, or remove the SSH server of the profile.
cancelled
timeout: bastion did not open the tunnel in 1.5 seconds. Check its address, its port and your network.
left: 0
postgresql: connected to db.internal, 1 ssh
left: 0
mysql: client 1, 2 ssh
after the end of ssh: client 2, 3 ssh
left: 0
postgresql: unreachable: bastion cannot reach db.internal:1. The host and the port are those that the SSH server sees.
mysql: unreachable: bastion cannot reach db.internal:1. The host and the port are those that the SSH server sees.
left: 0
ssh is told the password: false
`,
    stderr: "",
  })
  assert.deepEqual(native, node)
})

interface Held {
  readonly silent: readonly number[]
  readonly asking: readonly number[]
  readonly other: number
}

for (const [name, command, args] of ways) {
  /** Starts the program in a group of its own, and waits until it holds its tunnels. */
  const hold = async (t: TestContext) => {
    const folder = mkdtempSync(join(directory, "hold-"))
    const ssh = isWindows ? fakeSsh : ["/bin/sh", shell]
    const child = spawn(command, [...args, "hold", folder, ...ssh], {
      cwd: root,
      detached: !isWindows,
      stdio: ["ignore", "pipe", "inherit"],
    })
    const ended = once(child, "exit")
    const [line] = await once(child.stdout, "data")
    const held: Held = JSON.parse(String(line))
    const tunnels = [...held.silent, ...held.asking]
    assert.deepEqual([held.silent.length, held.asking.length], [2, 1])
    t.after(() => {
      // The end of the program also ends its tunnels, at any moment from then on.
      for (const pid of [child.pid ?? 0, ...tunnels, held.other]) {
        endProcess(pid)
      }
    })
    return { child, ended, held, tunnels }
  }

  describe(`with ${name}`, () => {
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      test(`${signal} of the program ends every ssh`, {
        // Windows needs a job object for a native program, which the app does not have yet.
        skip: isWindows && name !== "Node" && "TSQL-297 does it",
      }, async (t) => {
        const { child, ended, held, tunnels } = await hold(t)
        assert.deepEqual(tunnels.filter(isRunning), tunnels)
        const from = performance.now()
        child.kill(signal)
        await ended
        for (const pid of tunnels) {
          await untilGone(pid)
        }
        const took = performance.now() - from
        assert.ok(took < timeLimit(5000), `gone after ${Math.round(took)} ms`)
        // What it started beside them goes on, and did not keep them.
        assert.ok(isWindows || isRunning(held.other))
      })
    }

    test("Ctrl+C in the terminal ends only the ssh that can ask", {
      skip: isWindows && "TSQL-297 does it",
    }, async (t) => {
      const { child, held } = await hold(t)
      process.kill(-(child.pid ?? 0), "SIGINT")
      for (const pid of held.asking) {
        await untilGone(pid)
      }
      assert.deepEqual(held.silent.filter(isRunning), held.silent)
      assert.equal(child.exitCode, null)
      assert.equal(child.signalCode, null)
    })
  })
}
