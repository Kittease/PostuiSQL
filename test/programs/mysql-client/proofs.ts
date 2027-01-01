// Computes what each way to log in to MySQL and MariaDB answers, and prints it: the cryptography must
// give the same bytes natively.

import { signWithPassword } from "../../../src/engines/mysql/client/ed25519.ts"
import {
  cachingAnswer,
  nativeAnswer,
  parsecAnswer,
  sealPassword,
} from "../../../src/engines/mysql/client/login.ts"

export const expected = [
  "mysql_native_password",
  "sealed: 256 bytes",
  "not a key: ProtocolViolation",
]

/** An RSA key made for this program. Its private half was not kept. */
const publicKey = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAmE0NDVa7hQyjsSra2nzu
SqIFnNx3gYvdCLnxSkUGRDapZiXoB7xVDeFQgZQRRPMVCmiD49aPfBNfhZA2dbUG
LKb5RTUK77Dxr99gdKaThsvHRJ9VHzr3//DLfYAOnGEqFTPS7Zk20uSImIrG0U3d
Tlg25pZ4jy7xj/Iny9Sf6Ag93b9I98n7pp8cftmYwoOJG3KQefnbX8u5CHFFF+oS
YJ2A2sxtoXmA4OeSOU1NPEFbja+lumVVuWqJP+ytiHLTzdaQB0HWCgPtti2InosJ
9hDwsM0vXrjL0NOJvUQbcwaRDCc7skWKO/2oR2BTORqxaMetWad4sYl9wHBwOMJy
kQIDAQAB
-----END PUBLIC KEY-----
`

/** Prints the answers. */
export function run(): void {
  const nonce = Buffer.from("abcdefghijklmnopqrst", "latin1")
  const longNonce = Buffer.from("abcdefghijklmnopqrstuvwxyz012345", "latin1")
  for (const text of ["a", "s3cret é, longer than the nonce 🐬"]) {
    const password = Buffer.from(text, "utf8")
    const salt = Buffer.concat([Buffer.from([0x50, 1]), nonce.subarray(0, 18)])
    const answers: [string, Buffer][] = [
      ["mysql_native_password", nativeAnswer(password, nonce)],
      ["caching_sha2_password", cachingAnswer(password, nonce)],
      ["client_ed25519", signWithPassword(password, longNonce)],
      ["parsec", parsecAnswer(password, longNonce, salt, Buffer.alloc(32, 9))],
    ]
    for (const [name, answer] of answers) {
      console.log(`${name}: ${answer.toString("hex")}`)
    }
    // Its bytes are different each time.
    console.log(`sealed: ${sealPassword(password, nonce, publicKey).length} bytes`)
  }
  const wrong: [string, string, number][] = [
    ["not a key", "nothing", 1],
    ["a broken key", publicKey.replace("MII", "AAA"), 1],
    ["a password that is too long", publicKey, 1000],
  ]
  for (const [name, key, length] of wrong) {
    try {
      sealPassword(Buffer.alloc(length, 120), nonce, key)
      console.log(`${name}: sealed`)
    } catch (error) {
      console.log(`${name}: ${error instanceof Error ? `${error.name}: ${error.message}` : ""}`)
    }
  }
}
