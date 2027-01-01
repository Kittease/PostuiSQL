// Turns what `ssh` wrote into a sentence for the user. Its debug lines have the paths of keys: they
// decide nothing, and are never shown.
import { ConnectionError } from "../core/errors.ts"
import { visible } from "../core/visible.ts"
import { hostAndPort, type SshServer } from "./server.ts"

/** The status of a shell that did not find the program it had to run. */
const notFoundStatus = 127

/** What `ssh -v` writes beside its debug lines, and that is no reason to fail. */
const chatter =
  /^(?:debug\d: |OpenSSH_|Authenticated to |Transferred: |Bytes per second: |Disconnected from |Warning: Permanently added |\*\* )/

/** The error when there is no `ssh` to start. */
export function missingSshError(): ConnectionError {
  return new ConnectionError(
    "unreachable",
    "The ssh program was not found. Install OpenSSH, or remove the SSH server of the profile.",
  )
}

/** The error when `ssh` was still opening the tunnel at the end of the time it was given. */
export function slowSshError({ host }: SshServer, limitMs: number): ConnectionError {
  return new ConnectionError(
    "timeout",
    `${host} did not open the tunnel in ${limitMs / 1000} seconds. Check its address, its port and your network.`,
  )
}

/**
 * The error when `ssh` ended before the tunnel was ready.
 *
 * @param output all that it wrote on its standard error.
 * @param status null when a signal ended it.
 */
export function endedSshError(
  server: SshServer,
  output: string,
  status: number | null,
): ConnectionError {
  if (status === notFoundStatus) {
    return missingSshError()
  }
  const { host } = server
  const lines = reasonsIn(output)
  const says = (pattern: RegExp): boolean => lines.some((line) => pattern.test(line))

  // The keys come first: ssh also says that the check failed when a key changed or was revoked, and
  // such a key must never be taken for a new one.
  if (says(/REMOTE HOST IDENTIFICATION HAS CHANGED/)) {
    return new ConnectionError(
      "unreachable",
      `The key of ${host} is not the one that ssh knows. Another machine may be answering. Ask who runs it before you remove the old key with \`ssh-keygen -R\`.`,
    )
  }
  if (says(/REVOKED HOST KEY DETECTED/)) {
    return new ConnectionError(
      "unreachable",
      `The key of ${host} is marked as revoked on this machine. Another machine may be answering. Ask who runs it before you connect.`,
    )
  }
  if (says(/^No .*host key is known for .* requested strict checking/)) {
    return new ConnectionError(
      "unreachable",
      `ssh does not know the key of ${host}, and your ssh settings refuse a new one. Add the key to ~/.ssh/known_hosts, then try again.`,
    )
  }
  if (says(/^Host key verification failed/)) {
    return new ConnectionError(
      "ssh-host-key",
      `ssh does not know the key of ${host} yet. Run \`${commandOf(server)}\` once in a terminal to check the key, then try again.`,
    )
  }
  if (says(/^ssh: Could not resolve hostname /)) {
    return new ConnectionError(
      "unreachable",
      `ssh does not know ${host}. Check the name in the profile, or add it to ~/.ssh/config.`,
    )
  }
  // Without its parenthesis, it is a file or a network that is refused.
  if (says(/: Permission denied \(/)) {
    return new ConnectionError(
      "ssh-login",
      `${host} refused the login. Run \`${commandOf(server)}\` once in a terminal to see what it asks, or add your key to the agent with \`ssh-add\`.`,
    )
  }
  // The last one is a jump that does not reach the server.
  if (says(/^ssh: connect to host |^Connection timed out|^stdio forwarding failed/)) {
    return new ConnectionError(
      says(/timed out/) ? "timeout" : "unreachable",
      `${host} does not answer. Check its address, its port and your network.`,
    )
  }
  const last = lines.at(-1)
  const advice = `Run \`${commandOf(server)}\` in a terminal to see more.`
  return new ConnectionError(
    "unreachable",
    last === undefined
      ? `ssh could not open the tunnel through ${host}, and did not say why. ${advice}`
      : `ssh could not open the tunnel through ${host}: ${visible(last).replace(/\.$/, "")}. ${advice}`,
  )
}

/**
 * The error when the SSH server could not reach the database, or null as long as `ssh` says nothing of
 * it. Our client only sees a connection that closes.
 *
 * @param output what `ssh` wrote since the client connected. A line that is not whole yet is left out.
 */
export function refusedForwardError(
  server: SshServer,
  host: string,
  port: number,
  output: string,
): ConnectionError | null {
  const whole = output.slice(0, output.lastIndexOf("\n") + 1)
  const refusal = reasonsIn(whole).find((line) => /^channel \d+: open failed: /.test(line))
  if (refusal === undefined) {
    return null
  }
  const address = hostAndPort(host, port)
  return new ConnectionError(
    "unreachable",
    refusal.includes(": administratively prohibited")
      ? `${server.host} does not allow tunnels to ${address}. Ask who runs it.`
      : `${server.host} cannot reach ${address}. The host and the port are those that the SSH server sees.`,
  )
}

/** The lines that can say why `ssh` failed. */
function reasonsIn(output: string): string[] {
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !chatter.test(line))
}

/** What to type in a terminal to log in to the server. It needs no quotes: see `readSshServer`. */
function commandOf({ user, host, port }: SshServer): string {
  const option = port === null ? "" : ` -p ${port}`
  return `ssh${option} ${user === null ? "" : `${user}@`}${host}`
}
