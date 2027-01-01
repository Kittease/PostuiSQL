import assert from "node:assert/strict"
import {
  constants,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  pbkdf2Sync,
  privateDecrypt,
  sign,
  verify,
} from "node:crypto"
import { describe, test } from "node:test"
import { ConnectionError, Secret } from "../../../core/index.ts"
import { ProtocolViolation, xor } from "./bytes.ts"
import { signWithPassword } from "./ed25519.ts"
import {
  Authenticator,
  cachingAnswer,
  type Exposure,
  nativeAnswer,
  parsecAnswer,
  sealPassword,
} from "./login.ts"
import type { Greeting } from "./packets.ts"

const text = "s3cret é, longer than the nonce 🐬"
const password = Buffer.from(text, "utf8")
const nonce = Buffer.from("abcdefghijklmnopqrst", "latin1")
const longNonce = Buffer.from("abcdefghijklmnopqrstuvwxyz012345", "latin1")

const hash = (algorithm: string, ...parts: Buffer[]) =>
  createHash(algorithm).update(Buffer.concat(parts)).digest()

/** An Ed25519 key of the standard, from its seed. */
function keyOf(seed: Buffer) {
  const header = Buffer.from("302e020100300506032b657004220420", "hex")
  return createPrivateKey({ key: Buffer.concat([header, seed]), format: "der", type: "pkcs8" })
}

function greeting(plugin: string): Greeting {
  return {
    version: "8.4.13",
    connectionId: 7,
    nonce,
    capabilities: 0,
    mariadbCapabilities: 0,
    plugin,
  }
}

function authenticator(
  exposure: Exposure,
  allowCleartextPassword = false,
  given: string | null = text,
) {
  const secret = given === null ? null : new Secret(given)
  const options = { user: "ada", password: secret, exposure, allowCleartextPassword }
  const login = new Authenticator(options)
  login.start(greeting("mysql_native_password"))
  return login
}

/** The message with which a server asks for another plugin. */
const switchTo = (plugin: string, data = nonce) =>
  Buffer.concat([Buffer.from(`\xfe${plugin}\0`, "latin1"), data, Buffer.alloc(1)])

const fullPath = Buffer.from([1, 4])
const unproven: readonly Exposure[] = ["any-server", "local-socket", "network"]

function refused(problem: string, message: RegExp) {
  return (error: unknown) => {
    assert.ok(error instanceof ConnectionError, String(error))
    assert.equal(error.problem, problem)
    assert.match(error.message, message)
    assert.doesNotMatch(error.message, /s3cret/)
    return true
  }
}

describe("the proofs of the password, as the servers check them", () => {
  test("mysql_native_password", () => {
    const stored = hash("sha1", hash("sha1", password))
    const once = xor(nativeAnswer(password, nonce), hash("sha1", nonce, stored))
    assert.deepEqual(hash("sha1", once), stored)
  })

  test("caching_sha2_password", () => {
    const stored = hash("sha256", hash("sha256", password))
    const once = xor(cachingAnswer(password, nonce), hash("sha256", stored, nonce))
    assert.deepEqual(hash("sha256", once), stored)
  })

  test("ed25519 is the standard signature when the password has the 32 bytes of a seed", () => {
    for (let index = 0; index < 20; index++) {
      const seed = hash("sha256", Buffer.from([index]))
      const message = hash("sha512", seed).subarray(0, index * 3)
      assert.deepEqual(signWithPassword(seed, message), sign(null, message, keyOf(seed)))
    }
  })

  test("parsec", () => {
    const salt = Buffer.from("0123456789abcdefgh", "latin1")
    const own = Buffer.alloc(32, 9)
    for (const factor of [0, 3]) {
      const extended = Buffer.concat([Buffer.from([0x50, factor]), salt])
      const answer = parsecAnswer(password, longNonce, extended, own)
      assert.deepEqual(answer.subarray(0, 32), own)
      const seed = pbkdf2Sync(password, salt, 1024 * 2 ** factor, 32, "sha512")
      const signed = Buffer.concat([longNonce, own])
      assert.ok(verify(null, signed, createPublicKey(keyOf(seed)), answer.subarray(32)))
    }
    for (const wrong of [Buffer.from([0x51, 0, 1]), Buffer.from([0x50, 4, 1]), Buffer.from("P")]) {
      assert.throws(() => parsecAnswer(password, longNonce, wrong, own), ProtocolViolation)
    }
  })

  test("the RSA key of the server hides the password from the others", () => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
    const pem = publicKey.export({ type: "spki", format: "pem" }).toString()
    const sealed = sealPassword(password, nonce, pem)
    const padding = constants.RSA_PKCS1_OAEP_PADDING
    const opened = privateDecrypt({ key: privateKey, padding, oaepHash: "sha1" }, sealed)
    assert.equal(xor(opened, nonce).toString("utf8"), `${text}\0`)

    assert.throws(() => sealPassword(password, nonce, "not a key"), ProtocolViolation)
    const broken = "-----BEGIN PUBLIC KEY-----\nbm90IGEga2V5\n-----END PUBLIC KEY-----\n"
    assert.throws(() => sealPassword(password, nonce, broken), refused("login", /sslmode=require/))
  })
})

describe("a login", () => {
  test("starts with a proof, whatever the server proposes", () => {
    for (const plugin of ["mysql_clear_password", "sha256_password", "dialog", ""]) {
      const first = authenticator("network").start(greeting(plugin))
      assert.equal(first.plugin, "mysql_native_password")
      assert.deepEqual(first.answer, nativeAnswer(password, nonce))
    }
    const first = authenticator("network").start(greeting("caching_sha2_password"))
    assert.equal(first.plugin, "caching_sha2_password")
    assert.deepEqual(first.answer, cachingAnswer(password, nonce))
  })

  test("uses the nonce of the last switch", () => {
    const other = Buffer.from("ABCDEFGHIJKLMNOPQRST", "latin1")
    const login = authenticator("network")
    const signature = login.answer(switchTo("client_ed25519", longNonce))
    assert.deepEqual(signature, signWithPassword(password, longNonce))
    const answer = login.answer(switchTo("mysql_native_password", other))
    assert.deepEqual(answer, nativeAnswer(password, other))
    assert.equal(login.sentReadable, false)
  })

  test("goes on when the server has the password in its cache", () => {
    const login = authenticator("network")
    login.answer(switchTo("caching_sha2_password"))
    assert.equal(login.answer(Buffer.from([1, 3])), null)
    assert.equal(login.sentReadable, false)
  })

  /** The ways in which a server asks for the password itself. */
  const requests: [name: string, ask: (login: Authenticator) => Buffer | null][] = [
    [
      "caching_sha2_password",
      (login) => {
        login.answer(switchTo("caching_sha2_password"))
        return login.answer(fullPath)
      },
    ],
    ["sha256_password", (login) => login.answer(switchTo("sha256_password"))],
    ["mysql_clear_password", (login) => login.answer(switchTo("mysql_clear_password", nonce))],
  ]

  for (const [name, ask] of requests) {
    test(`${name}: the password is not given to a server that is not known`, () => {
      for (const exposure of unproven) {
        const login = authenticator(exposure)
        assert.throws(
          () => ask(login),
          refused(
            "login",
            /asks for the password itself.* was not sent.*allow_cleartext_password to true/,
          ),
        )
        assert.equal(login.sentReadable, false)
      }
    })

    test(`${name}: it is given to a server that is known, and with consent`, () => {
      const known = authenticator("known-server")
      assert.equal(ask(known)?.toString("utf8"), `${text}\0`)
      for (const exposure of ["any-server", "local-socket"] as const) {
        const login = authenticator(exposure, true)
        assert.equal(ask(login)?.toString("utf8"), `${text}\0`)
        assert.equal(login.sentReadable, true)
      }
    })

    test(`${name}: without a password, there is nothing to protect`, () => {
      for (const given of [null, ""]) {
        for (const exposure of unproven) {
          const login = authenticator(exposure, false, given)
          assert.deepEqual(ask(login), Buffer.alloc(1))
          assert.equal(login.sentReadable, false)
        }
      }
    })
  }

  test("without encryption, consent sends the password under the key of the server", () => {
    const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
    const key = Buffer.from(publicKey.export({ type: "spki", format: "pem" }).toString())
    for (const [plugin, request] of [
      ["caching_sha2_password", 2],
      ["sha256_password", 1],
    ] as const) {
      const login = authenticator("network", true)
      const first = login.answer(switchTo(plugin))
      const asked = plugin === "sha256_password" ? first : login.answer(fullPath)
      assert.deepEqual(asked, Buffer.from([request]))
      assert.equal(login.sentReadable, false)
      assert.equal(login.answer(Buffer.concat([Buffer.from([1]), key]))?.length, 256)
      assert.equal(login.sentReadable, true)
    }
    // This plugin has no key.
    const clear = authenticator("network", true).answer(switchTo("mysql_clear_password"))
    assert.equal(clear?.toString("utf8"), `${text}\0`)
  })

  test("a plugin that is not supported is named, without its control characters", () => {
    const attempts: [Buffer, RegExp][] = [
      [
        switchTo("dialog"),
        /^The account ada logs in with dialog, which PostuiSQL does not support/,
      ],
      [switchTo("\x1b[2J"), /logs in with \\x1b\[2J,/],
      [Buffer.from([0xfe]), /logs in with mysql_old_password,/],
    ]
    for (const [request, message] of attempts) {
      const login = authenticator("known-server")
      assert.throws(() => login.answer(request), refused("login", message))
    }
  })

  test("a question after the password is told apart from a password that is missing", () => {
    const question = Buffer.from("\x01\x04Password: ", "latin1")
    const login = authenticator("known-server")
    login.answer(switchTo("mysql_clear_password"))
    assert.throws(() => login.answer(question), refused("login", /more than a password/))
    const without = authenticator("known-server", false, null)
    without.answer(switchTo("mysql_clear_password"))
    assert.throws(
      () => without.answer(question),
      refused("password-missing", /asks for the password of ada/),
    )
  })

  test("a server that does not follow the steps is refused", () => {
    const wrong: Buffer[][] = [
      [fullPath],
      [switchTo("caching_sha2_password"), Buffer.from([1, 9])],
      [switchTo("caching_sha2_password"), Buffer.from([1])],
      [switchTo("client_ed25519", nonce)],
      [switchTo("parsec", nonce)],
      [switchTo("parsec", longNonce), Buffer.from("nothing")],
    ]
    for (const messages of wrong) {
      const login = authenticator("known-server")
      assert.throws(() => {
        for (const message of messages) {
          login.answer(message)
        }
      }, ProtocolViolation)
    }
  })
})
