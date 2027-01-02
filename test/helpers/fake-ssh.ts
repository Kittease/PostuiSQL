// A program in the place of `ssh`, with its arguments: node fake-ssh.ts <modes> <folder> <arguments>
//
// The first start takes the first of `modes`, which commas separate, and so on. The last one stays.
//
// - `open`: takes the port, then answers each client with its process id. A database on port 1 is one
//   that the SSH server cannot reach.
// - `relay`: as `open`, but leads each client to the port of the database on this machine, whatever the
//   name of its host.
// - `slow`: writes what a jump writes, then the line that comes before the port is taken. It goes on once
//   the file `go` is in the folder.
// - `silent`: never opens anything.
// - `login`: refuses the login.
// - `deaf`: as `open`, but `SIGTERM` does not end it.
//
// It adds a line to the file `starts` of the folder: its process id, then its arguments. Once it does
// what its mode says, it adds its process id to the file `reached`.
import { appendFileSync, existsSync, readFileSync, writeSync } from "node:fs"
import { connect, createServer } from "node:net"
import { join } from "node:path"

const [modes = "", folder = "", ...args] = process.argv.slice(2)
appendFileSync(join(folder, "starts"), `${process.pid} ${args.join(" ")}\n`)
const starts = readFileSync(join(folder, "starts"), "utf8").trim().split("\n").length
const names = modes.split(",")
const mode = names[starts - 1] ?? names.at(-1)

/** At once, even when the program then exits. */
function write(...lines: readonly string[]): void {
  writeSync(2, lines.map((line) => `${line}\n`).join(""))
}

function reached(): void {
  appendFileSync(join(folder, "reached"), `${process.pid}\n`)
}

const forward = /^127\.0\.0\.1:(\d+):(.+):(\d+)$/.exec(args[args.indexOf("-L") + 1] ?? "")
const [, port = "", host = "", hostPort = ""] = forward ?? []

function open(): void {
  let channel = 0
  const server = createServer((client) => {
    channel++
    client.on("error", () => {})
    write(`debug1: Connection to port ${port} forwarding to ${host} port ${hostPort} requested.`)
    if (hostPort === "1") {
      write(`channel ${channel}: open failed: connect failed: Connection refused`)
      client.destroy()
    } else if (mode === "relay") {
      const database = connect(Number(hostPort), "127.0.0.1")
      database.on("error", () => {})
      database.on("close", () => client.destroy())
      client.on("close", () => database.destroy())
      client.pipe(database)
      database.pipe(client)
    } else {
      client.end(String(process.pid))
    }
  })
  server.on("error", () => {
    write(
      `bind [127.0.0.1]:${port}: Address already in use`,
      `channel_setup_fwd_listener_tcpip: cannot listen to port: ${port}`,
      "Could not request local forwarding.",
    )
    process.exit(255)
  })
  server.listen(Number(port), "127.0.0.1", () => {
    write("debug1: Entering interactive session.")
    reached()
  })
}

write("debug1: OpenSSH_10.6p1, LibreSSL 3.3.6", "debug1: identity file /home/ada/.ssh/id type -1")
if (mode === "login") {
  write("ada@bastion: Permission denied (publickey).")
  process.exit(255)
} else if (mode === "silent") {
  // Keeps the program running.
  setInterval(() => {}, 1000)
  reached()
} else {
  if (mode === "deaf") {
    process.on("SIGTERM", () => {})
  }
  const listening = `debug1: Local forwarding listening on 127.0.0.1 port ${port}.`
  if (mode === "slow") {
    write("debug1: Entering interactive session.", listening)
    reached()
    const timer = setInterval(() => {
      if (existsSync(join(folder, "go"))) {
        clearInterval(timer)
        open()
      }
    }, 10)
  } else {
    write(listening)
    open()
  }
}
