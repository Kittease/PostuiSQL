import assert from "node:assert/strict"
import { createHash, X509Certificate } from "node:crypto"
import { readFileSync } from "node:fs"
import { describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { certificateHash } from "./certificate.ts"
import { boundExchanges } from "./testing.ts"

/** The bytes of a certificate of `test/fixtures/tls/`. */
function read(name: string): Buffer {
  const path = fileURLToPath(new URL(`../../../test/fixtures/tls/${name}.crt`, import.meta.url))
  return new X509Certificate(readFileSync(path)).raw
}

test("the hash is the one that OpenSSL gives for the same certificate", () => {
  assert.equal(certificateHash(read("server"))?.toString("hex"), boundExchanges.certificateHash)
  assert.equal(
    certificateHash(read("sha384"))?.toString("hex"),
    "e51b37420b421bae145417e10a8a7696c4bf467650ebc589f98fd0cdd47935ef72fe62bfb3e236cd4e3bf672e61caa91",
  )
})

describe("the hash of the signature is used, or SHA-256 when it is too weak", () => {
  for (const [name, hash] of [
    ["rsa-sha1", "sha256"],
    ["rsa-sha224", "sha224"],
    ["rsa-sha256", "sha256"],
    ["rsa-sha384", "sha384"],
    ["rsa-sha512", "sha512"],
    ["rsa-pss-sha1", "sha256"],
    ["rsa-pss-sha256", "sha256"],
    ["rsa-pss-sha384", "sha384"],
    ["ecdsa-sha1", "sha256"],
    ["ecdsa-sha256", "sha256"],
    ["ecdsa-sha384", "sha384"],
    ["ecdsa-sha512", "sha512"],
  ] as const) {
    test(`${name} gives ${hash}`, () => {
      const certificate = read(`signatures/${name}`)
      assert.deepEqual(certificateHash(certificate), createHash(hash).update(certificate).digest())
    })
  }

  test("MD5 gives sha256", () => {
    // OpenSSL no longer signs with it: the identifier of RSA with SHA-1 is changed to that of MD5.
    const certificate = read("signatures/rsa-sha1")
    const id = Buffer.from("2a864886f70d010105", "hex")
    const at = certificate.lastIndexOf(id)
    assert.ok(at > certificate.indexOf(id))
    certificate[at + id.length - 1] = 4
    const expected = createHash("sha256").update(certificate).digest()
    assert.deepEqual(certificateHash(certificate), expected)
  })
})

test("a certificate signed without a hash of its own has none", () => {
  assert.equal(certificateHash(read("ed25519")), null)
})

test("bytes that are not a whole certificate have none, wherever they stop", () => {
  const certificate = read("signatures/rsa-pss-sha384")
  for (let length = 0; length < certificate.length; length++) {
    assert.equal(certificateHash(certificate.subarray(0, length)), null)
  }
  for (const text of ["30", "3080", "3084ffffffff", "308400000000", "3003300130", "0400"]) {
    assert.equal(certificateHash(Buffer.from(text, "hex")), null, text)
  }
})
