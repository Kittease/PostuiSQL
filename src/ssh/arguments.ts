import { hostAndPort, type SshServer } from "./server.ts"

/** What a tunnel joins: a port of this machine, and a server as the SSH server sees it. */
export interface Forward {
  readonly localPort: number
  /** One that `isTunnelHost` accepts. */
  readonly host: string
  readonly port: number
}

/**
 * The arguments of the `ssh` that opens a tunnel. "SSH tunnels" in `docs/spec.md` says why each one is
 * there.
 *
 * @param asks whether `ssh` can ask its questions in the terminal. Otherwise it fails.
 */
export function sshArguments(server: SshServer, forward: Forward, asks: boolean): string[] {
  const args = ["-v", "-N", "-T", "-a", "-x", "-S", "none"]
  // Written in both cases: the configuration of the user can have it too.
  args.push("-o", `BatchMode=${asks ? "no" : "yes"}`)
  args.push("-o", "ExitOnForwardFailure=yes")
  args.push("-o", "ConnectTimeout=10")
  args.push("-o", "ServerAliveInterval=30")
  args.push("-L", `127.0.0.1:${forward.localPort}:${hostAndPort(forward.host, forward.port)}`)
  if (server.user !== null) {
    args.push("-l", server.user)
  }
  if (server.port !== null) {
    args.push("-p", String(server.port))
  }
  // ssh takes an IPv6 address without brackets here.
  args.push("--", server.host)
  return args
}
