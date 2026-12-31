// The answers of each authentication plugin of MySQL and MariaDB.
import {
  constants,
  createHash,
  createPrivateKey,
  pbkdf2Sync,
  publicEncrypt,
  randomBytes,
  sign,
} from "node:crypto"
import { xor } from "./bytes.ts"
import { signWithPassword } from "./ed25519.ts"

function digest(algorithm: "sha1" | "sha256", parts: Buffer[]): Buffer {
  return createHash(algorithm).update(Buffer.concat(parts)).digest()
}

/** SHA1(password) XOR SHA1(nonce + SHA1(SHA1(password))) */
function nativeAnswer(password: Buffer, nonce: Buffer): Buffer {
  const once = digest("sha1", [password])
  return xor(once, digest("sha1", [nonce, digest("sha1", [once])]))
}

/** SHA256(password) XOR SHA256(SHA256(SHA256(password)) + nonce) */
function cachingAnswer(password: Buffer, nonce: Buffer): Buffer {
  const once = digest("sha256", [password])
  return xor(once, digest("sha256", [digest("sha256", [once]), nonce]))
}

/** The password for the RSA key of the server, which `caching_sha2_password` takes without TLS. */
export function sealPassword(password: Buffer, nonce: Buffer, publicKey: string): Buffer {
  const padding = constants.RSA_PKCS1_OAEP_PADDING
  const text = xor(Buffer.concat([password, Buffer.alloc(1)]), nonce)
  return publicEncrypt({ key: publicKey, padding, oaepHash: "sha1" }, text)
}

/** What RFC 8410 puts before the 32 bytes of an Ed25519 seed. */
const seedHeader = Buffer.from("302e020100300506032b657004220420", "hex")

/** A signature of the standard Ed25519, for a seed of 32 bytes. */
export function signWithSeed(seed: Buffer, message: Buffer): Buffer {
  const key = createPrivateKey({
    key: Buffer.concat([seedHeader, seed]),
    format: "der",
    type: "pkcs8",
  })
  if (key.asymmetricKeyType !== "ed25519") {
    throw new Error("The seed was not read as an Ed25519 key.")
  }
  return sign(null, message, key)
}

/** The answer of the `parsec` plugin of MariaDB 11.6 and later to the salt of the account. */
export function parsecAnswer(password: Buffer, nonce: Buffer, salt: Buffer): Buffer {
  if (salt.readUInt8(0) !== 0x50 || salt.readUInt8(1) > 3) {
    throw new Error("The salt of the parsec plugin has a form that is not known.")
  }
  const rounds = 1024 << salt.readUInt8(1)
  const seed = pbkdf2Sync(password, salt.subarray(2), rounds, 32, "sha512")
  const own = randomBytes(32)
  return Buffer.concat([own, signWithSeed(seed, Buffer.concat([nonce, own]))])
}

/** The first answer to `plugin`, or null when this client does not know it. */
export function firstAnswer(
  plugin: string,
  password: Buffer,
  nonce: Buffer,
  encrypted: boolean,
): Buffer | null {
  switch (plugin) {
    case "mysql_native_password":
      return password.length === 0 ? password : nativeAnswer(password, nonce)
    case "caching_sha2_password":
      return password.length === 0 ? password : cachingAnswer(password, nonce)
    case "client_ed25519":
      return signWithPassword(password, nonce)
    case "parsec":
      return Buffer.alloc(0)
    case "mysql_clear_password":
    case "sha256_password":
      // It is the password itself.
      return encrypted ? Buffer.concat([password, Buffer.alloc(1)]) : null
    default:
      return null
  }
}
