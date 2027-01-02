// What the program knows of tunnels: a target goes in, and a tunnel that leads to it comes out.
import type { ConnectionTarget } from "../core/connection.ts"
import { ConnectionError } from "../core/errors.ts"
import type { HeldTunnel, TunnelOptions } from "../core/services.ts"
import { visible } from "../core/visible.ts"
import { isTunnelHost, readSshServer } from "./server.ts"
import type { TunnelSettings } from "./tunnel.ts"
import { Tunnels } from "./tunnels.ts"

/**
 * Gives the function that opens the tunnel of a target that has an SSH server, or joins the one that
 * leads to the same place, as `Tunnels.open` does. Nothing is created before its first call: most
 * programs have no tunnel.
 */
export function createTunnelOpener(
  settings?: TunnelSettings,
): (target: ConnectionTarget, options: TunnelOptions) => Promise<HeldTunnel> {
  let tunnels: Tunnels | null = null
  return async ({ ssh = "", host, port }, options) => {
    // The files of the profiles are checked when they are read. This is for a target made elsewhere.
    const server = readSshServer(ssh)
    if (server === null || !isTunnelHost(host)) {
      throw new ConnectionError(
        "unreachable",
        `No tunnel can lead to ${visible(host)} through ${visible(ssh)}. Check the host and the SSH server of the profile.`,
      )
    }
    tunnels ??= new Tunnels(settings)
    return tunnels.open({ server, host, port }, options)
  }
}
