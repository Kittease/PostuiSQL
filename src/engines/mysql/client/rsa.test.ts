import assert from "node:assert/strict"
import { constants, generateKeyPairSync, type KeyObject, privateDecrypt } from "node:crypto"
import { test } from "node:test"
import { encryptFor } from "./rsa.ts"

const pemOf = (key: KeyObject) => key.export({ type: "spki", format: "pem" }).toString()

/** Puts the bytes of a key between the two lines of its format. */
const wrap = (der: Buffer) =>
  `-----BEGIN PUBLIC KEY-----\n${der.toString("base64")}\n-----END PUBLIC KEY-----\n`

function open(privateKey: KeyObject, sealed: Buffer): Buffer {
  const padding = constants.RSA_PKCS1_OAEP_PADDING
  return privateDecrypt({ key: privateKey, padding, oaepHash: "sha1" }, sealed)
}

test("OpenSSL opens what is encrypted, for keys and texts of any length", () => {
  // 1030 bits do not fill their last byte.
  const keys: [bits: number, exponent: number][] = [
    [1024, 65537],
    [1030, 65537],
    [2048, 65537],
    [2048, 3],
  ]
  for (const [modulusLength, publicExponent] of keys) {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength, publicExponent })
    const length = Math.ceil(modulusLength / 8)
    for (const size of [0, 1, 20, length - 42]) {
      const text = Buffer.alloc(size, 0xa7)
      const sealed = encryptFor(pemOf(publicKey), text)
      assert.equal(sealed.length, length)
      assert.deepEqual(open(privateKey, sealed), text, `${modulusLength} bits, ${size} bytes`)
    }
    assert.throws(() => encryptFor(pemOf(publicKey), Buffer.alloc(length - 41)), /too long/)
  }
})

test("what is encrypted is different each time, and always as long as the key", () => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 1024 })
  const text = Buffer.from("s3cret")
  const seen = new Set<string>()
  // One in 256 starts with a zero, which must not be lost.
  for (let index = 0; index < 1000; index++) {
    const sealed = encryptFor(pemOf(publicKey), text)
    assert.equal(sealed.length, 128)
    seen.add(sealed.toString("hex"))
    if (sealed[0] === 0) {
      assert.deepEqual(open(privateKey, sealed), text)
    }
  }
  assert.equal(seen.size, 1000)
})

test("a key that is cut, changed or of another kind is refused", () => {
  const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 1024 })
  const der = publicKey.export({ type: "spki", format: "der" })
  const text = Buffer.from("s3cret")
  encryptFor(wrap(der), text)
  for (let length = 0; length < der.length; length++) {
    assert.throws(() => encryptFor(wrap(der.subarray(0, length)), text), `${length} bytes`)
  }
  const changed = (at: number, byte: number) => {
    const copy = Buffer.from(der)
    copy.writeUInt8(byte, at)
    return wrap(copy)
  }
  // The exponent is at the end, and the last byte of the modulus is before its 5 bytes.
  assert.throws(() => encryptFor(changed(der.length - 1, 0), text), /cannot be used/)
  assert.throws(() => encryptFor(changed(der.length - 6, 0), text), /cannot be used/)
  for (const other of ["ed25519", "x25519"] as const) {
    const pair = other === "ed25519" ? generateKeyPairSync(other) : generateKeyPairSync(other)
    assert.throws(() => encryptFor(pemOf(pair.publicKey), text), /not a key of RSA/)
  }
  const { publicKey: curve } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  assert.throws(() => encryptFor(pemOf(curve), text), /not a key of RSA/)
  for (const wrong of ["", "nothing", "-----BEGIN PUBLIC KEY-----\n-----END PUBLIC KEY-----"]) {
    assert.throws(() => encryptFor(wrong, text))
  }
})
