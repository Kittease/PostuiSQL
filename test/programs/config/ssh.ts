// SSH servers, the arguments of `ssh`, and what it says when there is no tunnel.
import { sshArguments } from "../../../src/ssh/arguments.ts"
import { endedSshError, refusedForwardError } from "../../../src/ssh/messages.ts"
import { isTunnelHost, readSshServer } from "../../../src/ssh/server.ts"
import * as said from "../../helpers/ssh-output.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "bastion: null bastion null",
  "ada@[2001:db8::1]:2222: ada 2001:db8::1 2222",
  "-oProxyCommand=id: refused",
  "-L 127.0.0.1:40123:[2001:db8::5]:5432 -l ada -p 2222 -- bastion",
  "ssh-host-key ssh does not know the key of bastion yet.",
  "ssh-login bastion refused the login. Run `ssh -p 2222 ada@bastion`",
  "unreachable The key of bastion is not the one that ssh knows.",
  "bastion does not allow tunnels to db.internal:5432.",
]

export async function run(): Promise<void> {
  const texts = ["bastion", "ada@b@bastion:22", "ada@[2001:db8::1]:2222", "[fe80::1%en0]", "[a]"]
  for (const text of [...texts, "-oProxyCommand=id", "bastion\n", "bastion:0", "bastion:65536"]) {
    const server = readSshServer(text)
    console.log(
      `${text}: ${server === null ? "refused" : `${server.user} ${server.host} ${server.port}`}`,
    )
  }
  console.log(isTunnelHost("db.internal"), isTunnelHost("::1"), isTunnelHost("/tmp"))

  const server = { user: "ada", host: "bastion", port: 2222 }
  const forward = { localPort: 40123, host: "2001:db8::5", port: 5432 }
  console.log(sshArguments(server, forward, false).join(" "))

  const runs = [
    ...said.missing,
    ...said.unknownName,
    ...said.unreachable,
    ...said.timedOut,
    ...said.unreachableBehindJump,
    ...said.newKey,
    ...said.newKeyRefused,
    ...said.changedKey,
    ...said.revokedKey,
    ...said.refusedLogin,
    ...said.takenPort,
  ]
  for (const { from, output, status } of runs) {
    const { problem, message } = endedSshError(server, output, status)
    console.log(`${from}: ${problem} ${message}`)
  }
  for (const output of [...said.refusedForwards, said.prohibitedForward, said.silentForward]) {
    console.log(refusedForwardError(server, "db.internal", 5432, output)?.message ?? "no reason")
  }
}
