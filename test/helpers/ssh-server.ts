// An SSH server of its own for a test file, on the network of the development databases: the service
// `ssh` of docker-compose.yml. Also runs as a native executable.
//
// The `ssh` of the system is used, with a configuration of the test: nothing in the `~/.ssh` of whoever
// runs the tests is read or written.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after } from "node:test"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../..", import.meta.url))

/** It only catches a hang: the first start can download the image. */
const hangMs = 300_000

/** How long a server stays when the test that started it was killed. */
const lifetimeSeconds = 3600

/** The passphrase of the key that `locked` uses. It must never be seen. */
export const passphrase = "a-passphrase-to-find"

/**
 * An SSH server that a test starts, stops and changes. `ssh` knows it under several names:
 *
 * - `bastion`: with a key that it accepts.
 * - `prohibited`: the same for a user that may not open tunnels.
 * - `denied`: with a key that it does not know.
 * - `locked`: with a key that it knows, and that has a passphrase.
 * - `stranger`: its own key is not known here.
 * - `changed`: another key is known here for it.
 * - `closed`: on a port where nothing listens.
 */
export interface SshTestServer {
  /** The folder of its files, whose path is in the arguments of each `ssh` of the test. */
  readonly directory: string
  /** A program that is the `ssh` of the system with this configuration. */
  readonly ssh: string
  /** A folder that only has that program, named `ssh`, to put first in `PATH`. */
  readonly bin: string
  /** Ends the server and its sessions. */
  stop(): void
  /** Starts it again, on the same port. */
  start(): void
  /** Makes `localhost`, as the SSH server sees it, lead to a service of `docker-compose.yml`. */
  leadLocalhostTo(service: string): void
  /** The processes that have its configuration: each `ssh`, and what ends it. */
  running(): readonly string[]
  /** Waits until none of them is left. */
  untilNoneRuns(): Promise<void>
}

/** Runs a program, and returns what it printed. Throws when it fails. */
function run(program: string, args: readonly string[], env: NodeJS.ProcessEnv = {}): string {
  // Not destructured: scriptc cannot.
  const result = spawnSync(program, [...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ...env },
    timeout: hangMs,
  })
  assert.equal(result.status, 0, `${program} ${args[0]} failed: ${result.stderr}`)
  return result.stdout.trim()
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Starts an SSH server, until the end of the tests. */
export async function startSshServer(): Promise<SshTestServer> {
  const directory = mkdtempSync(join(tmpdir(), "postuisql-ssh-"))
  const name = `postuisql-test-ssh-${randomBytes(6).toString("hex")}`
  after(() => {
    // Only the container of this test. It removes itself once it is stopped.
    spawnSync("docker", ["rm", "--force", name], { encoding: "utf8", timeout: hangMs })
    rmSync(directory, { recursive: true, force: true })
  })

  const makeKey = (file: string, secret: string) => {
    const args = ["-q", "-t", "ed25519", "-C", "test", "-N", secret, "-f", join(directory, file)]
    run("ssh-keygen", args)
    return readFileSync(join(directory, `${file}.pub`), "utf8").trim()
  }
  const keys = [makeKey("key", ""), makeKey("locked", passphrase)].join("\n")
  const other = makeKey("other", "")

  const env: NodeJS.ProcessEnv = { SSH_KEY: keys, SSH_LIFETIME: String(lifetimeSeconds) }
  const options = ["--detach", "--rm", "--no-deps", "--name", name, "--publish", "127.0.0.1::22"]
  run("docker", ["compose", "--profile", "ssh", "run", ...options, "ssh"], env)
  const inside = (script: string) => run("docker", ["exec", name, "sh", "-c", script])
  // The server writes this file once it listens.
  const untilListening = "until [ -s /run/sshd.pid ]; do sleep 0.05; done"
  inside(untilListening)
  const port = run("docker", ["port", name, "22/tcp"]).split(":").at(-1) ?? ""
  const hostKey = inside("cat /etc/ssh/ssh_host_ed25519_key.pub")

  const known = (key: string) => {
    const [type = "", value = ""] = key.split(" ")
    return `[127.0.0.1]:${port} ${type} ${value}\n`
  }
  writeFileSync(join(directory, "known"), known(hostKey))
  writeFileSync(join(directory, "changed"), known(other))
  writeFileSync(join(directory, "none"), "")
  const host = (alias: string, user: string, key: string, hosts: string, at = port) =>
    `Host ${alias}
  HostName 127.0.0.1
  Port ${at}
  User ${user}
  IdentityFile "${join(directory, key)}"
  UserKnownHostsFile "${join(directory, hosts)}"
`
  const config = join(directory, "config")
  writeFileSync(
    config,
    [
      host("bastion", "tunnel", "key", "known"),
      host("prohibited", "prohibited", "key", "known"),
      host("denied", "tunnel", "other", "known"),
      host("locked", "tunnel", "locked", "known"),
      host("stranger", "tunnel", "key", "none"),
      host("changed", "tunnel", "key", "changed"),
      // The port of a service that no machine has for this.
      host("closed", "tunnel", "key", "known", "1"),
      "Host *\n  IdentitiesOnly yes\n  IdentityAgent none\n  GlobalKnownHostsFile /dev/null\n",
    ].join(""),
  )
  const bin = join(directory, "bin")
  mkdirSync(bin)
  const ssh = join(bin, "ssh")
  writeFileSync(ssh, `#!/bin/sh\nexec /usr/bin/ssh -F '${config}' "$@"\n`)
  chmodSync(ssh, 0o755)

  const running = () => {
    const result = spawnSync("pgrep", ["-f", directory], { encoding: "utf8", timeout: hangMs })
    return result.stdout.split("\n").filter((line) => line !== "")
  }
  return {
    directory,
    ssh,
    bin,
    stop: () => {
      inside("pkill sshd; while pgrep sshd >/dev/null; do sleep 0.05; done; rm -f /run/sshd.pid")
    },
    start: () => {
      inside(`/usr/sbin/sshd && ${untilListening}`)
    },
    leadLocalhostTo: (service) => {
      // Docker mounts the file, so it is written rather than replaced.
      inside(
        `address=$(getent hosts ${service} | cut -d' ' -f1) && echo "$address localhost" > /etc/hosts`,
      )
    },
    running,
    untilNoneRuns: async () => {
      const end = performance.now() + 60_000
      while (running().length > 0) {
        assert.ok(performance.now() < end, "An ssh is left.")
        await wait(20)
      }
    },
  }
}
