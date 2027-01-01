// What only the key of the server can open: RSA with the padding OAEP and SHA-1 (RFC 8017, 7.1), as
// MySQL asks. `publicEncrypt` of `node:crypto` does the same, but brings every kind of key into the
// executable: 0.24 MB, which every user would download, whatever their server is.
//
// It does not run in constant time. Who could measure it is on this computer, or is the server, which
// reads the password anyway and waits for the network.
import { createHash, randomBytes } from "node:crypto"
import { xor } from "./bytes.ts"

/** The length of a SHA-1. */
const hashLength = 20

const sequence = 0x30
const bitString = 0x03
const integer = 0x02

/** What says that a key is one of RSA: its identifier, 1.2.840.113549.1.1.1, and no parameters. */
const rsaAlgorithm = "06092a864886f70d0101010500"

/** The smallest key that is used, in bytes. OpenSSL refuses smaller ones too: they can be broken. */
const smallestKey = 64
/** The largest ones, so that a server cannot make us compute without end. Nearly all have 65537. */
const largestKey = 2048
const largestExponent = 2n ** 64n

/** A public key. */
interface PublicKey {
  readonly modulus: bigint
  readonly exponent: bigint
  /** The length of the modulus in bytes, which is that of what is encrypted. */
  readonly length: number
}

/** Reads the values of a text in DER, one after the other. Throws when it is not what is expected. */
class DerReader {
  readonly #bytes: Buffer
  #at = 0

  constructor(bytes: Buffer) {
    this.#bytes = bytes
  }

  /** The content of the next value, which must be of this kind. */
  next(tag: number): Buffer {
    if (this.#byte() !== tag) {
      throw new Error("This is not a key of RSA.")
    }
    const first = this.#byte()
    let length = first
    if (first >= 0x80) {
      length = 0
      for (let left = first - 0x80; left > 0; left--) {
        length = length * 256 + this.#byte()
      }
    }
    const end = this.#at + length
    if (end > this.#bytes.length) {
      throw new Error("This key is cut.")
    }
    const content = this.#bytes.subarray(this.#at, end)
    this.#at = end
    return content
  }

  #byte(): number {
    if (this.#at >= this.#bytes.length) {
      throw new Error("This key is cut.")
    }
    return this.#bytes.readUInt8(this.#at++)
  }
}

const pemText = /-----BEGIN PUBLIC KEY-----([\sA-Za-z0-9+/=]+)-----END PUBLIC KEY-----/

/** Reads a key between `-----BEGIN PUBLIC KEY-----` and `-----END PUBLIC KEY-----`. */
function readPublicKey(pem: string): PublicKey {
  const text = pemText.exec(pem)?.[1]
  const key = new DerReader(new DerReader(Buffer.from(text ?? "", "base64")).next(sequence))
  if (key.next(sequence).toString("hex") !== rsaAlgorithm) {
    throw new Error("This is not a key of RSA.")
  }
  // The first byte says how many bits are left over at the end: none.
  const numbers = new DerReader(new DerReader(key.next(bitString).subarray(1)).next(sequence))
  const modulus = toNumber(numbers.next(integer))
  const exponent = toNumber(numbers.next(integer))
  const length = Math.ceil(modulus.toString(16).length / 2)
  const isOdd = (modulus & 1n) === 1n && (exponent & 1n) === 1n
  const isLong = length >= smallestKey && length <= largestKey
  if (!isOdd || !isLong || exponent < 3n || exponent > largestExponent) {
    throw new Error("This key cannot be used.")
  }
  return { modulus, exponent, length }
}

/** Encrypts a text for the owner of a public key. Throws when the key or the length is not right. */
export function encryptFor(publicKey: string, text: Buffer): Buffer {
  const { modulus, exponent, length } = readPublicKey(publicKey)
  const room = length - 2 * hashLength - 2
  if (text.length > room) {
    throw new Error("The text is too long for this key.")
  }
  const label = createHash("sha1").digest()
  const block = Buffer.concat([label, Buffer.alloc(room - text.length), Buffer.from([1]), text])
  const seed = randomBytes(hashLength)
  const hiddenBlock = xor(block, mask(seed, block.length))
  const hiddenSeed = xor(seed, mask(hiddenBlock, hashLength))
  const message = toNumber(Buffer.concat([hiddenSeed, hiddenBlock]))
  const sealed = power(message, exponent, modulus)
  return Buffer.from(sealed.toString(16).padStart(length * 2, "0"), "hex")
}

/** MGF1: as many bytes as asked, that look drawn and depend on the seed alone. */
function mask(seed: Buffer, length: number): Buffer {
  const parts: Buffer[] = []
  for (let index = 0; index * hashLength < length; index++) {
    const counter = Buffer.alloc(4)
    counter.writeUInt32BE(index, 0)
    parts.push(createHash("sha1").update(seed).update(counter).digest())
  }
  return Buffer.concat(parts).subarray(0, length)
}

function power(value: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n
  let step = value % modulus
  for (let left = exponent; left > 0n; left >>= 1n) {
    if ((left & 1n) === 1n) {
      result = (result * step) % modulus
    }
    step = (step * step) % modulus
  }
  return result
}

function toNumber(bytes: Buffer): bigint {
  return BigInt(`0x${bytes.toString("hex")}`)
}
