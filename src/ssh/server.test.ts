import assert from "node:assert/strict"
import { test } from "node:test"
import { hostAndPort, isTunnelHost, readSshServer, type SshServer } from "./server.ts"

const accepted: readonly (readonly [text: string, server: SshServer])[] = [
  ["bastion", { user: null, host: "bastion", port: null }],
  ["ada@bastion", { user: "ada", host: "bastion", port: null }],
  ["bastion.example.com:2222", { user: null, host: "bastion.example.com", port: 2222 }],
  ["ada@bastion:1", { user: "ada", host: "bastion", port: 1 }],
  ["bastion:65535", { user: null, host: "bastion", port: 65535 }],
  ["ada@[2001:db8::1]:2222", { user: "ada", host: "2001:db8::1", port: 2222 }],
  ["[::1]", { user: null, host: "::1", port: null }],
  ["[::ffff:10.0.0.1]:22", { user: null, host: "::ffff:10.0.0.1", port: 22 }],
  ["10.0.0.1:22", { user: null, host: "10.0.0.1", port: 22 }],
  ["Prod_Bastion-2", { user: null, host: "Prod_Bastion-2", port: null }],
  // The last "@" ends the user, as for ssh.
  ["ada@corp.example@bastion", { user: "ada@corp.example", host: "bastion", port: null }],
  ["ada.b+ops-1_x@bastion", { user: "ada.b+ops-1_x", host: "bastion", port: null }],
]

const refused: readonly string[] = [
  "",
  " ",
  // An option of ssh.
  "-bastion",
  "-oProxyCommand=id",
  "-ada@bastion",
  "ada@-bastion",
  "-l@bastion:22",
  "[-oProxyCommand=id]",
  // Something a shell would read.
  " bastion",
  "bastion ",
  "bastion -v",
  "ada b@bastion",
  "bastion\t",
  '"bastion"',
  "'bastion'",
  "ada'@bastion",
  "bastion;id",
  "ada;id@bastion",
  "$(id)",
  "$(id)@bastion",
  "bastion$(id)",
  "`id`",
  "$HOME",
  "bastion|id",
  "bastion&",
  "bastion>x",
  "bastion\\x",
  // What ssh replaces in its configuration.
  "%h",
  "ada%r@bastion",
  // Something that ends a line.
  "bastion\n",
  "\nbastion",
  "bastion\nProxyCommand id",
  "bastion:22\n",
  "ada\n@bastion",
  "bastion\0",
  // The port.
  "bastion:",
  "bastion:0",
  "bastion:00000",
  "bastion:65536",
  "bastion:99999999999",
  "bastion:-1",
  "bastion:+22",
  "bastion:22.5",
  "bastion:ssh",
  "bastion:22:23",
  // The address.
  "2001:db8::1",
  "[2001:db8::1",
  "2001:db8::1]",
  "[2001:db8::1]2222",
  "[2001:db8::1]:",
  "[2001:db8::1]:0",
  "[bastion]",
  "[10.0.0.1]",
  "[]",
  "[fe80::1%en0]",
  "[fe80::1%$(id)]",
  "[::1;id]",
  // The rest.
  "@bastion",
  "ada@",
  "ada:secret@bastion",
  "ssh://bastion",
  "bastion/22",
  "bastion,other",
  "bastión",
]

for (const [text, server] of accepted) {
  test(`${text} is an SSH server`, () => {
    assert.deepEqual(readSshServer(text), server)
  })
}

for (const text of refused) {
  test(`${JSON.stringify(text)} is refused as an SSH server`, () => {
    assert.equal(readSshServer(text), null)
  })
}

test("the host of a database behind a tunnel follows the same rule, without brackets", () => {
  for (const host of ["db.internal", "localhost", "10.0.0.1", "db_1-a", "2001:db8::5", "::1"]) {
    assert.equal(isTunnelHost(host), true, host)
  }
  const wrong = ["", "-oProxyCommand=id", "/var/run/postgresql", "a b", "a;b", "$(id)", "db\n"]
  for (const host of [...wrong, "db:5432", "[::1]", "fe80::1%en0", "%h", "ada@db", "é", '"db"']) {
    assert.equal(isTunnelHost(host), false, host)
  }
})

test("only an IPv6 address is in brackets", () => {
  assert.equal(hostAndPort("db.internal", 5432), "db.internal:5432")
  assert.equal(hostAndPort("2001:db8::5", 5432), "[2001:db8::5]:5432")
})
