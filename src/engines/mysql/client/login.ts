// The login: what to answer to each authentication plugin of MySQL and MariaDB.
//
// Most plugins only need a proof that we know the password. Some need the password itself, which the
// server can then read: see `Exposure`. Neither server proves who it is, unlike PostgreSQL with SCRAM.
import {
  constants,
  createHash,
  createPrivateKey,
  pbkdf2Sync,
  publicEncrypt,
  randomBytes,
  sign,
} from "node:crypto"
import { ConnectionError, type Secret, visible } from "../../../core/index.ts"
import { PacketReader, ProtocolViolation, xor } from "./bytes.ts"
import { signWithPassword } from "./ed25519.ts"
import { answerKind, type Greeting } from "./packets.ts"

/**
 * Who could read a password that is sent as it is:
 *
 * - `known-server`: the server alone, whose certificate was checked.
 * - `any-server`: whoever answers. The connection is encrypted, but the certificate proves nothing.
 * - `local-socket`: a program of this computer.
 * - `network`: everyone between us and the server.
 */
export type Exposure = "known-server" | "any-server" | "local-socket" | "network"

/** What a login depends on, besides the greeting. */
export interface LoginOptions {
  readonly user: string
  /** Null and an empty one both mean that there is none. */
  readonly password: Secret | null
  readonly exposure: Exposure
  /**
   * Whether the user accepts that the password is sent as it is to a server that is not known. With
   * `known-server`, it does not matter.
   */
  readonly allowCleartextPassword: boolean
}

const nativePassword = "mysql_native_password"
const cachingSha2 = "caching_sha2_password"

/** The requests for the RSA key of the server, by plugin. */
const keyRequests: Readonly<Record<"caching" | "sha256", number>> = { caching: 2, sha256: 1 }

/** What the server says inside `caching_sha2_password`. */
const fastPath = 3
const fullPath = 4

/** The length of the nonce, with the two plugins that only MariaDB has and with the others. */
const longNonce = 32
const shortNonce = 20

/** The first answer: the plugin that made it, and its bytes. */
export interface FirstAnswer {
  readonly plugin: string
  readonly answer: Buffer
}

/**
 * Answers the server during one login. Create one for each connection, send what `start` gives with
 * the name of the user, then give every message of the server to `answer` until it accepts us.
 *
 * It throws a `ConnectionError` when the login cannot go on, and a `ProtocolViolation` when the
 * server does not follow the protocol. The connection must then be closed.
 */
export class Authenticator {
  readonly #options: LoginOptions
  readonly #password: Buffer
  #plugin = ""
  #nonce: Buffer = Buffer.alloc(0)
  #waitsForKey = false
  #sentReadable = false

  constructor(options: LoginOptions) {
    this.#options = options
    this.#password = Buffer.from(options.password?.reveal() ?? "", "utf8")
  }

  /** Whether there is a password to give. */
  get hasPassword(): boolean {
    return this.#password.length > 0
  }

  /** Whether the password was sent in a form that the other side can read. */
  get sentReadable(): boolean {
    return this.#sentReadable
  }

  /**
   * The answer to the greeting. It is always a proof, since the server asks again when the account
   * has another plugin than the one it proposed.
   */
  start({ plugin, nonce }: Greeting): FirstAnswer {
    this.#plugin = plugin === cachingSha2 ? cachingSha2 : nativePassword
    this.#nonce = nonce
    return { plugin: this.#plugin, answer: this.#firstAnswer() }
  }

  /** The bytes to send, or null when there is nothing to answer. */
  answer(packet: Buffer): Buffer | null {
    const reader = new PacketReader(packet)
    if (reader.peek() === answerKind.switch) {
      reader.int1()
      // Without a name, the server means the plugin of MySQL 4.0.
      this.#plugin = reader.left === 0 ? "mysql_old_password" : reader.zeroText()
      this.#nonce = nonceIn(reader.rest())
      this.#waitsForKey = false
      return this.#firstAnswer()
    }
    if (reader.peek() === answerKind.more) {
      // MariaDB leaves this byte out when nothing can be confused.
      reader.int1()
    }
    return this.#nextAnswer(reader.rest())
  }

  #firstAnswer(): Buffer {
    switch (this.#plugin) {
      case nativePassword:
        return this.hasPassword ? nativeAnswer(this.#password, this.#nonce) : Buffer.alloc(0)
      case cachingSha2:
        return this.hasPassword ? cachingAnswer(this.#password, this.#nonce) : Buffer.alloc(0)
      case "client_ed25519":
        this.#checkNonce(longNonce)
        return signWithPassword(this.#password, this.#nonce)
      case "parsec":
        this.#checkNonce(longNonce)
        // The server first has to tell the salt of the account.
        return Buffer.alloc(0)
      case "sha256_password":
        if (this.hasPassword && this.#options.exposure === "network") {
          return this.#askForKey(keyRequests.sha256)
        }
        return this.#readablePassword()
      case "mysql_clear_password":
        return this.#readablePassword()
      default:
        throw new ConnectionError(
          "login",
          `The account ${visible(this.#options.user)} logs in with ${visible(this.#plugin)}, which PostuiSQL does not support. Use an account with one of these: caching_sha2_password, mysql_native_password, ed25519, parsec.`,
        )
    }
  }

  /** What follows the first answer, inside the same plugin. */
  #nextAnswer(data: Buffer): Buffer | null {
    if (this.#waitsForKey) {
      this.#waitsForKey = false
      this.#sentReadable = true
      return sealPassword(this.#password, this.#nonce, data.toString("latin1"))
    }
    if (this.#plugin === "parsec") {
      return parsecAnswer(this.#password, this.#nonce, data, randomBytes(longNonce))
    }
    if (this.#plugin === cachingSha2 && data.length === 1) {
      const step = data.readUInt8(0)
      if (step === fastPath) {
        return null
      }
      if (step === fullPath) {
        // The server does not have the account in its cache, and needs the password to check it.
        return this.hasPassword && this.#options.exposure === "network"
          ? this.#askForKey(keyRequests.caching)
          : this.#readablePassword()
      }
    }
    if (this.#plugin === "mysql_clear_password") {
      // PAM asks again when it got nothing, and can have other questions, such as a code.
      throw this.hasPassword
        ? new ConnectionError(
            "login",
            `The server asks ${visible(this.#options.user)} for more than a password, which PostuiSQL does not support. Use an account that only needs a password.`,
          )
        : missingPassword(this.#options.user)
    }
    throw new ProtocolViolation("The server did not follow the steps of the login.")
  }

  /**
   * Asks for the RSA key of the server, which hides the password from the network. The key comes from
   * whoever answers, so the password is readable for them: it needs the same consent.
   */
  #askForKey(request: number): Buffer {
    this.#checkConsent()
    this.#waitsForKey = true
    return Buffer.from([request])
  }

  /** The password itself, with the zero that ends it. */
  #readablePassword(): Buffer {
    if (this.hasPassword) {
      this.#checkConsent()
      this.#sentReadable = true
    }
    return Buffer.concat([this.#password, Buffer.alloc(1)])
  }

  /** Throws unless the password can be given to the other side. Nothing was sent yet. */
  #checkConsent(): void {
    const { exposure, allowCleartextPassword } = this.#options
    if (exposure === "known-server" || allowCleartextPassword) {
      return
    }
    throw new ConnectionError("login", `${refusals[exposure]} ${remedies[exposure]}`)
  }

  #checkNonce(length: number): void {
    if (this.#nonce.length !== length) {
      throw new ProtocolViolation("The server did not follow the steps of the login.")
    }
  }
}

/** The error of a server that needs a password when there is none. */
export function missingPassword(user: string): ConnectionError {
  return new ConnectionError(
    "password-missing",
    `The server asks for the password of ${visible(user)}, and there is none. Give one and connect again.`,
  )
}

const refusals: Readonly<Record<Exclude<Exposure, "known-server">, string>> = {
  "any-server":
    "The server asks for the password itself, and its certificate does not prove which server it is, so another one could be reading it. The password was not sent.",
  "local-socket":
    "The server asks for the password itself, and nothing proves which program is behind this socket. The password was not sent.",
  network:
    "The server asks for the password itself, and the connection is not encrypted, so another server could be reading it. The password was not sent.",
}

const consent = "set allow_cleartext_password = true in the profile to send it all the same."
const checkIt =
  "Set sslmode to verify-full, and sslrootcert to the certificate file of its authority, or"

const remedies: Readonly<Record<Exclude<Exposure, "known-server">, string>> = {
  "any-server": `${checkIt} ${consent}`,
  "local-socket": `If you trust it, ${consent}`,
  network: `${checkIt} ${consent}`,
}

/** The nonce that comes with the name of a plugin. It usually has a zero after it. */
function nonceIn(data: Buffer): Buffer {
  return data.subarray(0, data.length >= longNonce ? longNonce : shortNonce)
}

function digest(algorithm: "sha1" | "sha256", parts: Buffer[]): Buffer {
  return createHash(algorithm).update(Buffer.concat(parts)).digest()
}

/** SHA1(password) XOR SHA1(nonce + SHA1(SHA1(password))) */
export function nativeAnswer(password: Buffer, nonce: Buffer): Buffer {
  const once = digest("sha1", [password])
  return xor(once, digest("sha1", [nonce, digest("sha1", [once])]))
}

/** SHA256(password) XOR SHA256(SHA256(SHA256(password)) + nonce) */
export function cachingAnswer(password: Buffer, nonce: Buffer): Buffer {
  const once = digest("sha256", [password])
  return xor(once, digest("sha256", [digest("sha256", [once]), nonce]))
}

/** The password for the RSA key of the server. Whoever gave the key can read it. */
export function sealPassword(password: Buffer, nonce: Buffer, publicKey: string): Buffer {
  if (!publicKey.startsWith("-----BEGIN PUBLIC KEY-----") || nonce.length === 0) {
    throw new ProtocolViolation("The server did not send the key that the login needs.")
  }
  const text = xor(Buffer.concat([password, Buffer.alloc(1)]), nonce)
  try {
    const padding = constants.RSA_PKCS1_OAEP_PADDING
    return publicEncrypt({ key: publicKey, padding, oaepHash: "sha1" }, text)
  } catch {
    // Not the error itself, which is about a text that has the password.
    throw new ConnectionError(
      "login",
      "The password could not be encrypted with the key of the server. Connect with sslmode=require, which does not need this key.",
    )
  }
}

/** What RFC 8410 puts before the 32 bytes of an Ed25519 seed. */
const seedHeader = "302e020100300506032b657004220420"

/** A signature of the standard Ed25519, for a seed of 32 bytes. */
function signWithSeed(seed: Buffer, message: Buffer): Buffer {
  const key = createPrivateKey({
    key: Buffer.concat([Buffer.from(seedHeader, "hex"), seed]),
    format: "der",
    type: "pkcs8",
  })
  // Never the case, but scriptc only links Ed25519 into a program that has this text.
  if (key.asymmetricKeyType !== "ed25519") {
    throw new ProtocolViolation("The key of the login is not one of Ed25519.")
  }
  return sign(null, message, key)
}

/**
 * The answer of the `parsec` plugin of MariaDB, 11.6 and later, to the salt of the account.
 *
 * @param own 32 random bytes of ours.
 */
export function parsecAnswer(password: Buffer, nonce: Buffer, salt: Buffer, own: Buffer): Buffer {
  const reader = new PacketReader(salt)
  const method = reader.int1()
  const factor = reader.int1()
  // `P` for PBKDF2. More rounds than the protocol has would only keep us busy.
  if (method !== 0x50 || factor > 3) {
    throw new ProtocolViolation("The server did not follow the steps of the login.")
  }
  const seed = pbkdf2Sync(password, reader.rest(), 1024 << factor, 32, "sha512")
  return Buffer.concat([own, signWithSeed(seed, Buffer.concat([nonce, own]))])
}
