// The client side of SCRAM-SHA-256 (RFC 5802 and RFC 7677), with or without channel binding. Each
// function takes and returns the data of the SASL messages.
import { createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto"
import { AuthenticationError } from "./errors.ts"
import { saslprep } from "./saslprep.ts"

/** The name of the mechanism, as the server offers it. */
export const scramSha256 = "SCRAM-SHA-256"
/** The same with channel binding: the login is then only good for one server certificate. */
export const scramSha256Plus = "SCRAM-SHA-256-PLUS"

/**
 * What the client says about channel binding: it does without (`n`), it could but the server did not
 * offer it (`y`), or it does it (`p`). The server refuses `y` when it did offer it: someone between
 * the two then took the offer away. None of them names another user to act as.
 */
export const scramHeaders = {
  without: "n,,",
  notOffered: "y,,",
  bound: "p=tls-server-end-point,,",
} as const

/** One of `scramHeaders`. */
export type ScramHeader = (typeof scramHeaders)[keyof typeof scramHeaders]

const noBytes: Buffer = Buffer.alloc(0)
const keyLength = 32
/**
 * PostgreSQL uses 4096 unless `scram_iterations` says otherwise. The hash blocks the program, about
 * one second per million, so a hostile server could freeze it with a huge number.
 */
const maxIterations = 10_000_000

/** The last message of the client, and what the server must answer to it. */
export interface ScramProof {
  readonly response: Buffer
  readonly serverSignature: Buffer
}

/** A new random text for `scramFirstMessage`. Never use one twice. */
export function scramNonce(): string {
  return randomBytes(18).toString("base64")
}

/** Opens the exchange. The user is left empty: PostgreSQL uses the one of the startup message. */
export function scramFirstMessage(
  nonce: string,
  header: ScramHeader = scramHeaders.without,
): Buffer {
  return Buffer.from(`${header}n=,r=${nonce}`, "latin1")
}

/**
 * Answers the challenge of the server with a proof that we know the password. `firstMessage` is
 * what we sent, and `challenge` what the server replied.
 *
 * @param certificateHash what the login is bound to, when the first message says that it is.
 */
export function scramProof(
  password: string,
  firstMessage: Buffer,
  challenge: Buffer,
  certificateHash: Buffer = noBytes,
): ScramProof {
  const first = firstMessage.toString("latin1")
  // The header ends with the second comma.
  const header = firstMessage.subarray(0, first.indexOf(",", first.indexOf(",") + 1) + 1)
  const { nonce, salt, iterations } = readChallenge(challenge)
  if (!nonce.startsWith(first.slice(first.indexOf(",r=") + 3))) {
    throw new AuthenticationError(
      "protocol",
      "The server answered another login than this one. Try to connect again.",
    )
  }

  const binding = Buffer.concat([header, certificateHash]).toString("base64")
  const unproven = `c=${binding},r=${nonce}`
  const exchange = Buffer.concat([
    firstMessage.subarray(header.length),
    Buffer.from(",", "latin1"),
    challenge,
    Buffer.from(`,${unproven}`, "latin1"),
  ])
  const secret = Buffer.from(saslprep(password), "utf8")
  const salted = pbkdf2Sync(secret, salt, iterations, keyLength, "sha256")
  const clientKey = hmac(salted, Buffer.from("Client Key", "latin1"))
  const storedKey = createHash("sha256").update(clientKey).digest()
  const proof = xor(clientKey, hmac(storedKey, exchange))
  const serverKey = hmac(salted, Buffer.from("Server Key", "latin1"))
  return {
    response: Buffer.from(`${unproven},p=${proof.toString("base64")}`, "latin1"),
    serverSignature: hmac(serverKey, exchange),
  }
}

/**
 * Checks the last message of the server. Throws unless it holds the expected signature, which only
 * a server that knows the password, or its hash, can compute.
 */
export function checkServerSignature(expected: Buffer, finalMessage: Buffer): void {
  const text = finalMessage.toString("latin1")
  const refusal = /^e=([\x21-\x2b\x2d-\x7e]+)/.exec(text)
  if (refusal) {
    throw new AuthenticationError("protocol", `The server refused the login: ${refusal[1]}.`)
  }
  const signature = readBase64(/^v=([^,]+)(?:,|$)/.exec(text)?.[1])
  if (signature === null) {
    throw unreadable()
  }
  if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) {
    throw new AuthenticationError(
      "server-signature",
      "The server did not prove that it knows your password, so it may not be the one you expect. Check the host and the port.",
    )
  }
}

interface Challenge {
  readonly nonce: string
  readonly salt: Buffer
  readonly iterations: number
}

/** Reads `r=<nonce>,s=<salt>,i=<iterations>`. Extensions may follow, which a client can ignore. */
function readChallenge(challenge: Buffer): Challenge {
  const parts = /^r=([\x21-\x2b\x2d-\x7e]+),s=([^,]+),i=([1-9][0-9]*)(?:,|$)/.exec(
    challenge.toString("latin1"),
  )
  const nonce = parts?.[1]
  const salt = readBase64(parts?.[2])
  if (nonce === undefined || salt === null) {
    throw unreadable()
  }
  const iterations = Number(parts?.[3])
  if (iterations > maxIterations) {
    throw new AuthenticationError(
      "unsupported",
      `The server asks to hash the password ${parts?.[3]} times, and PostuiSQL accepts at most ${maxIterations}. Set a lower scram_iterations on the server, then set the password again.`,
    )
  }
  return { nonce, salt, iterations }
}

/** Decodes base64, or returns null when the text is not exactly that. */
function readBase64(text: string | undefined): Buffer | null {
  if (text === undefined) {
    return null
  }
  const bytes = Buffer.from(text, "base64")
  return bytes.toString("base64") === text ? bytes : null
}

function unreadable(): AuthenticationError {
  return new AuthenticationError(
    "protocol",
    "The server sent a login message that PostuiSQL cannot read. Check that the host and the port are those of a PostgreSQL server.",
  )
}

function hmac(key: Buffer, data: Buffer): Buffer {
  return createHmac("sha256", key).update(data).digest()
}

function xor(left: Buffer, right: Buffer): Buffer {
  const result = Buffer.alloc(left.length)
  for (let index = 0; index < left.length; index++) {
    result[index] = (left[index] ?? 0) ^ (right[index] ?? 0)
  }
  return result
}
