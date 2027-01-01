import assert from "node:assert/strict"
import { test } from "node:test"
import * as said from "../../test/helpers/ssh-output.ts"
import type { ConnectionProblem } from "../core/index.ts"
import { endedSshError, missingSshError, refusedForwardError, slowSshError } from "./messages.ts"

const server = { user: null, host: "bastion", port: null }

const noAnswer = "bastion does not answer. Check its address, its port and your network."

/** The rows of the table "Errors" of `docs/spec.md`, then what it does not have. */
const rows: readonly (readonly [
  name: string,
  outputs: readonly said.SshOutput[],
  problem: ConnectionProblem,
  message: string,
])[] = [
  [
    "no ssh",
    said.missing,
    "unreachable",
    "The ssh program was not found. Install OpenSSH, or remove the SSH server of the profile.",
  ],
  [
    "an unknown name",
    said.unknownName,
    "unreachable",
    "ssh does not know bastion. Check the name in the profile, or add it to ~/.ssh/config.",
  ],
  ["no answer", said.unreachable, "unreachable", noAnswer],
  ["no answer in time", said.timedOut, "timeout", noAnswer],
  ["a jump that does not reach it", said.unreachableBehindJump, "unreachable", noAnswer],
  [
    "a new key",
    said.newKey,
    "ssh-host-key",
    "ssh does not know the key of bastion yet. Run `ssh bastion` once in a terminal to check the key, then try again.",
  ],
  [
    "a changed key",
    said.changedKey,
    "unreachable",
    "The key of bastion is not the one that ssh knows. Another machine may be answering. Ask who runs it before you remove the old key with `ssh-keygen -R`.",
  ],
  [
    "a refused login",
    said.refusedLogin,
    "ssh-login",
    "bastion refused the login. Run `ssh bastion` once in a terminal to see what it asks, or add your key to the agent with `ssh-add`.",
  ],
  [
    "a new key that the settings refuse",
    said.newKeyRefused,
    "unreachable",
    "ssh does not know the key of bastion, and your ssh settings refuse a new one. Add the key to ~/.ssh/known_hosts, then try again.",
  ],
  [
    "a revoked key",
    said.revokedKey,
    "unreachable",
    "The key of bastion is marked as revoked on this machine. Another machine may be answering. Ask who runs it before you connect.",
  ],
  [
    "another cause",
    said.takenPort,
    "unreachable",
    "ssh could not open the tunnel through bastion: Could not request local forwarding. Run `ssh bastion` in a terminal to see more.",
  ],
]

for (const [name, outputs, problem, message] of rows) {
  for (const { from, output, status } of outputs) {
    test(`${name}, as ssh ${from} says it`, () => {
      const error = endedSshError(server, output, status)
      assert.equal(error.message, message)
      assert.equal(error.problem, problem)
      assert.doesNotMatch(error.message, /debug|id_ed25519|SHA256/)
    })
  }
}

test("an ssh that cannot be started is told as one that is not there", () => {
  const [missing] = said.missing
  assert.equal(
    missingSshError().message,
    endedSshError(server, missing?.output ?? "", missing?.status ?? 0).message,
  )
})

test("the command to run has the user and the port of the profile", () => {
  const output = "ada@10.0.0.1: Permission denied (publickey).\n"
  const other = { user: "ada", host: "bastion", port: 2222 }
  assert.match(endedSshError(other, output, 255).message, /`ssh -p 2222 ada@bastion`/)
})

test("an ssh that only wrote debug lines gave no reason", () => {
  const output = [
    "OpenSSH_for_Windows_9.5p2, LibreSSL 3.8.2",
    "debug1: identity file /home/ada/.ssh/id_ed25519 type -1",
    "debug2: Host key verification failed.",
    "Warning: Permanently added 'bastion' (ED25519) to the list of known hosts.",
    "** WARNING: connection is not using a post-quantum key exchange algorithm.",
    'Authenticated to 127.0.0.1 ([127.0.0.1]:22) using "publickey".',
    "Transferred: sent 3672, received 3520 bytes, in 2.0 seconds",
    "Bytes per second: sent 1808.2, received 1733.3",
  ].join("\n")
  for (const text of ["", output]) {
    assert.equal(
      endedSshError(server, text, null).message,
      "ssh could not open the tunnel through bastion, and did not say why. Run `ssh bastion` in a terminal to see more.",
    )
  }
})

test("a text of the SSH server cannot move the cursor", () => {
  const { message } = endedSshError(server, "Go \x1b[2Jaway\n", 255)
  assert.match(message, /: Go \\x1b\[2Jaway\. Run/)
})

test("the SSH server tells why it does not reach the database", () => {
  for (const output of said.refusedForwards) {
    const error = refusedForwardError(server, "db.internal", 5432, output)
    assert.equal(error?.problem, "unreachable")
    assert.equal(
      error?.message,
      "bastion cannot reach db.internal:5432. The host and the port are those that the SSH server sees.",
    )
  }
  assert.equal(
    refusedForwardError(server, "2001:db8::5", 5432, said.prohibitedForward)?.message,
    "bastion does not allow tunnels to [2001:db8::5]:5432. Ask who runs it.",
  )
})

test("a tunnel that takes too long to open says how long it had", () => {
  const error = slowSshError(server, 30_000)
  assert.equal(error.problem, "timeout")
  assert.equal(
    error.message,
    "bastion did not open the tunnel in 30 seconds. Check its address, its port and your network.",
  )
})

test("there is no reason while ssh has not written it whole", () => {
  assert.equal(refusedForwardError(server, "db.internal", 5432, ""), null)
  assert.equal(refusedForwardError(server, "db.internal", 5432, said.silentForward), null)
  const end = said.prohibitedForward.indexOf("istratively")
  const cut = said.prohibitedForward.slice(0, end)
  assert.equal(refusedForwardError(server, "db.internal", 5432, cut), null)
})
