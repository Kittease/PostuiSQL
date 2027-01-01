import type { ChannelBinding, Secret } from "../../core/index.ts"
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
  type ScramHeader,
  scramFirstMessage,
  scramHeaders,
  scramNonce,
  scramProof,
  scramSha256,
  scramSha256Plus,
} from "./scram.ts"

/**
 * What the next message must be: a request (`start`), the challenge of SCRAM, its signature, or
 * the end of the login (`answered`).
 */
type Step = "start" | "challenge" | "signature" | "answered"

/** What a login can be bound to, and whether it must be. */
export interface BindingRules {
  readonly mode: ChannelBinding
  readonly encrypted: boolean
  /** What `certificateHash` gives for the certificate of the server. Null without encryption too. */
  readonly certificateHash: Buffer | null
}

const noBinding: BindingRules = { mode: "prefer", encrypted: false, certificateHash: null }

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
  readonly #nonce: string
  readonly #binding: BindingRules
  #header: ScramHeader = scramHeaders.without
  /** The hash of the certificate that the login is bound to. Empty when it is not. */
  #boundHash: Buffer = Buffer.alloc(0)
  #firstMessage: Buffer = Buffer.alloc(0)
  #step: Step = "start"
  #serverSignature: Buffer = Buffer.alloc(0)
  #warning: string | null = null

  /** `nonce` must be random and new; only tests choose it. Without `binding`, nothing is encrypted. */
  constructor(
    user: string,
    password: Secret | undefined,
    nonce: string = scramNonce(),
    binding: BindingRules = noBinding,
  ) {
    this.#user = user
    this.#password = password
    this.#nonce = nonce
    this.#binding = binding
  }

  /** What the user should know about the way the login goes, as a sentence, or null. */
  get warning(): string | null {
    return this.#warning
  }

  /**
   * Whether the server is checking what we said about channel binding. If it refuses the
   * authorization now, the encrypted connection does not lead straight to it.
   */
  get checksBinding(): boolean {
    return (
      this.#header !== scramHeaders.without &&
      (this.#step === "challenge" || this.#step === "signature")
    )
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
        this.#refuseUnbound()
        return encodePassword(this.#reveal())
      case "authenticationMd5Password":
        this.#advance("start", "answered")
        this.#refuseUnbound()
        return encodePassword(md5Password(this.#user, this.#reveal(), message.salt))
      case "authenticationSasl": {
        this.#advance("start", "challenge")
        const mechanism = this.#chooseMechanism(message.mechanisms)
        // Asked for here so that a missing password is known before anything is sent.
        this.#reveal()
        this.#firstMessage = scramFirstMessage(this.#nonce, this.#header)
        return encodeSaslInitialResponse(mechanism, this.#firstMessage)
      }
      case "authenticationSaslContinue": {
        this.#advance("challenge", "signature")
        const password = this.#reveal()
        const proof = scramProof(password, this.#firstMessage, message.data, this.#boundHash)
        this.#serverSignature = proof.serverSignature
        return encodeSaslResponse(proof.response)
      }
      case "authenticationSaslFinal":
        this.#advance("signature", "answered")
        checkServerSignature(this.#serverSignature, message.data)
        return null
      case "authenticationOk":
        // A server may need no password, but it cannot skip its own part of SCRAM.
        if (this.#step === "start") {
          this.#refuseUnbound()
        } else {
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

  /** Chooses how to log in among what the server offers, and what to say about channel binding. */
  #chooseMechanism(offered: readonly string[]): string {
    const { mode, encrypted, certificateHash } = this.#binding
    const offersBinding = offered.includes(scramSha256Plus)
    if (offersBinding && certificateHash !== null && mode !== "disable") {
      this.#header = scramHeaders.bound
      this.#boundHash = certificateHash
      return scramSha256Plus
    }
    if (mode === "require" && offersBinding && encrypted) {
      throw new AuthenticationError(
        "channel-binding",
        "The certificate of the server is signed in a way that no login can be bound to, such as Ed25519, and channel_binding=require needs it. No password was sent. Use a certificate signed with RSA or ECDSA on the server, or choose channel_binding=prefer.",
      )
    }
    this.#refuseUnbound()
    if (!offered.includes(scramSha256)) {
      throw unsupported(offered.join(", "))
    }
    if (encrypted && mode === "prefer") {
      if (offersBinding) {
        // Not "notOffered", which is false and which the server refuses.
        this.#warning =
          "The login is not bound to the certificate of the server, which is signed in a way that does not allow it, such as Ed25519. Use a certificate signed with RSA or ECDSA on the server, or channel_binding=disable to no longer see this message."
      } else if (certificateHash !== null) {
        this.#header = scramHeaders.notOffered
      }
    }
    return scramSha256
  }

  /** Stops a login that is not bound to the certificate of the server when it must be. */
  #refuseUnbound(): void {
    if (this.#binding.mode === "require") {
      throw new AuthenticationError(
        "channel-binding",
        "The server did not offer to bind the login to its certificate, which channel_binding=require needs, so no password was sent. Another computer may be answering in its place. If this server cannot do it, choose channel_binding=prefer.",
      )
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
