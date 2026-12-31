import type { Secret } from "../../core/index.ts"
import {
  encodePassword,
  encodeSaslInitialResponse,
  encodeSaslResponse,
} from "../protocol/encode.ts"
import type { BackendMessage } from "../protocol/messages.ts"
import { AuthenticationError } from "./errors.ts"
import { md5Password } from "./md5.ts"
import {
  checkServerSignature,
  scramFirstMessage,
  scramNonce,
  scramProof,
  scramSha256,
} from "./scram.ts"

/**
 * What the next message must be: a request (`start`), the challenge of SCRAM, its signature, or
 * the end of the login (`answered`).
 */
type Step = "start" | "challenge" | "signature" | "answered"

/**
 * Answers the authentication requests of one login. Create one for each connection, give it every
 * message the server sends after the startup message, and write the bytes it returns.
 *
 * ```ts
 * const answer = authenticator.answer(message)
 * if (answer !== null) socket.write(answer)
 * ```
 */
export class Authenticator {
  readonly #user: string
  readonly #password: Secret | undefined
  readonly #firstMessage: Buffer
  #step: Step = "start"
  #serverSignature: Buffer = Buffer.alloc(0)

  /** `nonce` must be random and new; only tests choose it. */
  constructor(user: string, password: Secret | undefined, nonce: string = scramNonce()) {
    this.#user = user
    this.#password = password
    this.#firstMessage = scramFirstMessage(nonce)
  }

  /**
   * Returns the message to send, or null when there is nothing to send, as for every message that
   * is not about authentication. Throws an `AuthenticationError` when the login cannot go on; the
   * connection must then be closed.
   */
  answer(message: BackendMessage): Buffer | null {
    switch (message.type) {
      case "authenticationCleartextPassword":
        this.#advance("start", "answered")
        return encodePassword(this.#reveal())
      case "authenticationMd5Password":
        this.#advance("start", "answered")
        return encodePassword(md5Password(this.#user, this.#reveal(), message.salt))
      case "authenticationSasl":
        this.#advance("start", "challenge")
        if (!message.mechanisms.includes(scramSha256)) {
          throw unsupported(message.mechanisms.join(", "))
        }
        // Asked for here so that a missing password is known before anything is sent.
        this.#reveal()
        return encodeSaslInitialResponse(scramSha256, this.#firstMessage)
      case "authenticationSaslContinue": {
        this.#advance("challenge", "signature")
        const proof = scramProof(this.#reveal(), this.#firstMessage, message.data)
        this.#serverSignature = proof.serverSignature
        return encodeSaslResponse(proof.response)
      }
      case "authenticationSaslFinal":
        this.#advance("signature", "answered")
        checkServerSignature(this.#serverSignature, message.data)
        return null
      case "authenticationOk":
        // A server may need no password, but it cannot skip its own part of SCRAM.
        if (this.#step !== "start") {
          this.#advance("answered", "answered")
        }
        return null
      case "authenticationKerberosV5":
        throw unsupported("Kerberos V5")
      case "authenticationGss":
      case "authenticationGssContinue":
        throw unsupported("GSSAPI")
      case "authenticationSspi":
        throw unsupported("SSPI")
      default:
        return null
    }
  }

  #advance(from: Step, to: Step): void {
    if (this.#step !== from) {
      throw new AuthenticationError(
        "protocol",
        "The server did not follow the steps of the login, so it may not be the one you expect. Check the host and the port.",
      )
    }
    this.#step = to
  }

  /** The password. PostgreSQL never accepts an empty one, so it counts as missing. */
  #reveal(): string {
    const password = this.#password?.reveal() ?? ""
    if (password === "") {
      throw new AuthenticationError(
        "password-missing",
        `The server asks for the password of ${this.#user}, and there is none. Give one and connect again.`,
      )
    }
    return password
  }
}

function unsupported(method: string): AuthenticationError {
  return new AuthenticationError(
    "unsupported",
    `The server asks for ${method} authentication, which PostuiSQL does not support. Use a role that logs in with a password.`,
  )
}
