// Reads the SSH server of a profile. A cloned repository can bring one, so only what `ssh` and the
// commands of `~/.ssh/config` cannot take for an option or a command is accepted.
import { isIPv6 } from "node:net"
import { readPort } from "../core/server-url.ts"

/** The SSH server that leads to a database. `readSshServer` makes it, and nothing else does. */
export interface SshServer {
  /** Null to let `ssh` choose it. */
  readonly user: string | null
  /** A `Host` of `~/.ssh/config`, a name or an address. An IPv6 address has no brackets here. */
  readonly host: string
  /** Null to let `ssh` choose it. */
  readonly port: number | null
}

/** What a text that `readSshServer` refuses should be, to follow the name of its key. */
export const sshServerRule =
  "must be an SSH server, such as bastion, ada@bastion, bastion:2222 or ada@[2001:db8::1]:2222. Put its other settings in ~/.ssh/config."

// A name or an IPv6 address in brackets. The last "@" ends the user, as for ssh.
const serverPattern =
  /^(?:([a-z0-9_.+@][a-z0-9_.+@-]*)@)?(?:([a-z0-9_.][a-z0-9_.-]*)|\[([^\]]+)\])(?::(\d+))?$/i

const namePattern = /^[a-z0-9_.][a-z0-9_.-]*$/i

/** Reads `[user@]host[:port]`, where an IPv6 host is in brackets. Null for anything else. */
export function readSshServer(text: string): SshServer | null {
  const match = serverPattern.exec(text)
  if (match === null) {
    return null
  }
  // `?? null` stops the native program when a part is absent. None of them is empty when it is there.
  const user = match[1] ?? ""
  const name = match[2] ?? ""
  const address = match[3] ?? ""
  const portText = match[4] ?? ""
  const port = readPort(portText)
  if ((name === "" && !isAddress(address)) || (portText !== "" && port === undefined)) {
    return null
  }
  return {
    user: user === "" ? null : user,
    host: name === "" ? address : name,
    port: port === undefined ? null : port,
  }
}

/**
 * Whether a tunnel can lead to that host of a database: a name, or an address without brackets. It
 * follows the same rule as the host of an SSH server.
 */
export function isTunnelHost(host: string): boolean {
  return namePattern.test(host) || isAddress(host)
}

/** Writes `host:port`, with an IPv6 address in brackets. */
export function hostAndPort(host: string, port: number): string {
  return host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`
}

/** An IPv6 address. One with a zone is refused: what follows its "%" can be any text. */
function isAddress(text: string): boolean {
  return isIPv6(text) && !text.includes("%")
}
