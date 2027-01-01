// The signature of the `client_ed25519` plugin of MariaDB. It is Ed25519, except that the key comes
// from the SHA-512 of the whole password, where the standard has a seed of 32 bytes. `crypto.sign`
// only takes a seed, so the arithmetic is here. `parsec` has a seed, and uses it too: `crypto.sign`
// would bring every kind of key into the executable (see rsa.ts).
//
// It does not run in constant time. Who could measure it is on this computer, or is the server, which
// gets one signature for each login and waits for the network.
import { createHash } from "node:crypto"
import { reversed } from "./bytes.ts"

const prime = 2n ** 255n - 19n
const order = 2n ** 252n + 27742317777372353535851937790883648493n
/** -121665/121666, written here so that nothing is computed when the program starts. */
const curveD = 37095705934669439343138083508754565189542113879843219016388785533085940283555n

/** A point in extended coordinates: x = X/Z, y = Y/Z, T = XY/Z. */
class Point {
  readonly x: bigint
  readonly y: bigint
  readonly z: bigint
  readonly t: bigint

  constructor(x: bigint, y: bigint, z: bigint, t: bigint) {
    this.x = x
    this.y = y
    this.z = z
    this.t = t
  }

  add(other: Point): Point {
    const a = modulo((this.y - this.x) * (other.y - other.x))
    const b = modulo((this.y + this.x) * (other.y + other.x))
    const c = modulo(2n * this.t * other.t * curveD)
    const d = modulo(2n * this.z * other.z)
    const e = b - a
    const f = d - c
    const g = d + c
    const h = b + a
    return new Point(modulo(e * f), modulo(g * h), modulo(f * g), modulo(e * h))
  }

  times(factor: bigint): Point {
    let result = new Point(0n, 1n, 1n, 0n)
    let step: Point = this
    for (let left = factor; left > 0n; left >>= 1n) {
      if ((left & 1n) === 1n) {
        result = result.add(step)
      }
      step = step.add(step)
    }
    return result
  }

  encode(): Buffer {
    const inverse = power(this.z, prime - 2n)
    const x = modulo(this.x * inverse)
    const y = modulo(this.y * inverse)
    return littleEndian(y | ((x & 1n) << 255n))
  }
}

const baseX = 15112221349535400772501151409588531511454012693041857206046113283949847762202n
const baseY = 46316835694926478169428394003475163141307993866256225615783033603165251855960n

function modulo(value: bigint): bigint {
  const rest = value % prime
  return rest < 0n ? rest + prime : rest
}

function power(value: bigint, exponent: bigint): bigint {
  let result = 1n
  let step = modulo(value)
  for (let left = exponent; left > 0n; left >>= 1n) {
    if ((left & 1n) === 1n) {
      result = modulo(result * step)
    }
    step = modulo(step * step)
  }
  return result
}

function littleEndian(value: bigint): Buffer {
  return reversed(Buffer.from(value.toString(16).padStart(64, "0"), "hex"))
}

function toNumber(bytes: Buffer): bigint {
  return BigInt(`0x${reversed(bytes).toString("hex")}`)
}

function sha512(parts: Buffer[]): Buffer {
  return createHash("sha512").update(Buffer.concat(parts)).digest()
}

/** The 64 bytes that prove to a MariaDB server that we know the password. */
export function signWithPassword(password: Buffer, message: Buffer): Buffer {
  const base = new Point(baseX, baseY, 1n, modulo(baseX * baseY))
  const hash = sha512([password])
  const secret = Buffer.from(hash.subarray(0, 32))
  secret.writeUInt8(secret.readUInt8(0) & 248, 0)
  secret.writeUInt8((secret.readUInt8(31) & 63) | 64, 31)
  const scalar = toNumber(secret)
  const publicKey = base.times(scalar).encode()
  const nonce = toNumber(sha512([hash.subarray(32), message])) % order
  const point = base.times(nonce).encode()
  const challenge = toNumber(sha512([point, publicKey, message])) % order
  return Buffer.concat([point, littleEndian((nonce + challenge * scalar) % order)])
}
