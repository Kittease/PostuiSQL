// What real `ssh -v` programs wrote when they could not open a tunnel: OpenSSH 9.5 for Windows, 10.2 on
// Ubuntu and 10.6 on macOS. The names of the users and the paths are changed, and most of the debug
// lines are left out.

/** What one version of `ssh` wrote, and its status. */
export interface SshOutput {
  readonly from: string
  readonly output: string
  readonly status: number
}

/** The debug lines name keys, and some of them look like a reason to fail. */
const debug = [
  "debug1: Reading configuration data /home/ada/.ssh/config",
  "debug1: identity file /home/ada/.ssh/id_ed25519 type -1",
  "debug1: load_hostkeys: fopen /etc/ssh/ssh_known_hosts2: No such file or directory",
  "debug1: connect to address 127.0.0.1 port 22: Connection refused",
  "debug1: Authentications that can continue: publickey",
  "debug1: Offering public key: /home/ada/.ssh/id_ed25519 ED25519 SHA256:FdJZgG9R9fdg7ubSXUu8 explicit",
  "debug1: No more authentication methods to try.",
]

function windows(lines: readonly string[], status = 255): SshOutput {
  const all = ["OpenSSH_for_Windows_9.5p2, LibreSSL 3.8.2", ...debug, ...lines, ""]
  return { from: "9.5 for Windows", output: all.join("\r\n"), status }
}

function linux(lines: readonly string[], status = 255): SshOutput {
  const all = ["debug1: OpenSSH_10.2p1 Ubuntu-2ubuntu3.8, OpenSSL 3.5.5", ...debug, ...lines, ""]
  return { from: "10.2 on Ubuntu", output: all.join("\n"), status }
}

function macos(lines: readonly string[], status = 255): SshOutput {
  const all = ["debug1: OpenSSH_10.6p1, LibreSSL 3.3.6", ...debug, ...lines, ""]
  return { from: "10.6 on macOS", output: all.join("\n"), status }
}

function changed(known: string, address: string, removal: readonly string[]): string[] {
  return [
    "@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@",
    "@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @",
    "@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@",
    "IT IS POSSIBLE THAT SOMEONE IS DOING SOMETHING NASTY!",
    "Someone could be eavesdropping on you right now (man-in-the-middle attack)!",
    "It is also possible that a host key has just been changed.",
    "The fingerprint for the ED25519 key sent by the remote host is",
    "SHA256:dEh6sfBGpUoHHnWaSC4HybeEfkuYhnNHmkBsJW7ptJM.",
    "Please contact your system administrator.",
    `Add correct host key in ${known} to get rid of this message.`,
    `Offending ED25519 key in ${known}:1`,
    ...removal,
    `Host key for ${address} has changed and you have requested strict checking.`,
    "Host key verification failed.",
  ]
}

const authenticated = 'Authenticated to 127.0.0.1 ([127.0.0.1]:22022) using "publickey".'

/** No `ssh`: what the shell that starts it writes. */
export const missing: readonly SshOutput[] = [
  { from: "dash", output: "sh: 1: exec: ssh: not found\n", status: 127 },
  { from: "bash", output: "sh: line 0: exec: ssh: not found\n", status: 127 },
]

export const unknownName: readonly SshOutput[] = [
  windows(["ssh: Could not resolve hostname nowhere.invalid: No such host is known. "]),
  linux(["ssh: Could not resolve hostname nowhere.invalid: Name or service not known"]),
  macos([
    "ssh: Could not resolve hostname nowhere.invalid: nodename nor servname provided, or not known",
  ]),
]

export const unreachable: readonly SshOutput[] = [
  macos(["ssh: connect to host 127.0.0.1 port 1: Connection refused"]),
  // Not seen in a run: the same line, with the texts that the three systems have for these errors.
  windows(["ssh: connect to host 127.0.0.1 port 1: Connection refused"]),
  linux(["ssh: connect to host 10.0.0.9 port 22: No route to host"]),
  linux(["ssh: connect to host 10.0.0.9 port 22: Permission denied"]),
]

export const timedOut: readonly SshOutput[] = [
  macos(["ssh: connect to host 10.255.255.1 port 22: Operation timed out"]),
  // Not seen in a run, as above.
  linux(["ssh: connect to host 10.255.255.1 port 22: Connection timed out"]),
]

/** A jump of `ProxyJump` that answers, and does not reach the SSH server. */
export const unreachableBehindJump: readonly SshOutput[] = [
  macos([
    authenticated,
    "debug1: Entering interactive session.",
    "channel 0: open failed: connect failed: Connection refused",
    "stdio forwarding failed",
    "kex_exchange_identification: Connection closed by remote host",
    "Connection closed by UNKNOWN port 65535",
  ]),
]

export const newKey: readonly SshOutput[] = [
  windows(["Host key verification failed."]),
  linux(["Host key verification failed."]),
  macos(["Host key verification failed."]),
]

/** A new key, with `StrictHostKeyChecking yes` in the configuration of the user. */
export const newKeyRefused: readonly SshOutput[] = [
  macos([
    "No ED25519 host key is known for [127.0.0.1]:22022 and you have requested strict checking.",
    "Host key verification failed.",
  ]),
]

export const changedKey: readonly SshOutput[] = [
  windows(changed("C:/Users/ada/.ssh/known_hosts", "127.0.0.1", [])),
  linux(
    changed("/home/ada/.ssh/known_hosts", "[127.0.0.1]:22022", [
      "  remove with:",
      "  ssh-keygen -f '/home/ada/.ssh/known_hosts' -R '[127.0.0.1]:22022'",
    ]),
  ),
  macos(changed("/Users/ada/.ssh/known_hosts", "[127.0.0.1]:22022", [])),
]

export const revokedKey: readonly SshOutput[] = [
  macos([
    "@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@",
    "@       WARNING: REVOKED HOST KEY DETECTED!               @",
    "@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@",
    "The ED25519 host key for [127.0.0.1]:22022 is marked as revoked.",
    "This could mean that a stolen key is being used to",
    "impersonate this host.",
    "ED25519 host key for [127.0.0.1]:22022 was revoked and you have requested strict checking.",
    "Host key verification failed.",
  ]),
]

export const refusedLogin: readonly SshOutput[] = [
  windows(["ada@127.0.0.1: Permission denied (publickey,password,keyboard-interactive)."]),
  linux(["ada@127.0.0.1: Permission denied (publickey)."]),
  macos(["ada@127.0.0.1: Permission denied (publickey)."]),
]

/** A port of this machine that another program has: a cause that has no sentence of its own. */
export const takenPort: readonly SshOutput[] = [
  macos([
    authenticated,
    "debug1: Local forwarding listening on 127.0.0.1 port 22022.",
    "bind [127.0.0.1]:22022: Address already in use",
    "channel_setup_fwd_listener_tcpip: cannot listen to port: 22022",
    "Could not request local forwarding.",
  ]),
]

/** What an `ssh` that goes on writes when the far side refuses a connection. */
function open(reason: string): string {
  return [
    authenticated,
    "debug1: Local forwarding listening on 127.0.0.1 port 40123.",
    "debug1: Entering interactive session.",
    "debug1: Connection to port 40123 forwarding to db.internal port 5432 requested.",
    "debug1: channel 1: new direct-tcpip [direct-tcpip] (inactive timeout: 0)",
    ...(reason === "" ? [] : [`channel 1: open failed: ${reason}`]),
    "debug1: channel 1: free: direct-tcpip: listening port 40123 for db.internal port 5432",
    "",
  ].join("\n")
}

/** The same on Linux and macOS, but for the last text, which is only the one of macOS. */
export const refusedForwards: readonly string[] = [
  open("connect failed: Connection refused"),
  open("connect failed: nodename nor servname provided, or not known"),
]

export const prohibitedForward = open("administratively prohibited: open failed")

/** The SSH server of Windows gives no reason. */
export const silentForward = open("").replaceAll("\n", "\r\n")
