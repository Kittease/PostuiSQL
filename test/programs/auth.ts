// Computes the answers of each authentication method and prints them. The smoke test runs it with
// Node and as a native executable, which proves that the cryptography works in both.

import { Secret } from "../../src/core/index.ts"
import { Authenticator } from "../../src/pg/auth/authenticator.ts"
import { AuthenticationError } from "../../src/pg/auth/errors.ts"
import { md5Password } from "../../src/pg/auth/md5.ts"
import { saslprep } from "../../src/pg/auth/saslprep.ts"
import {
  checkServerSignature,
  scramFirstMessage,
  scramNonce,
  scramProof,
} from "../../src/pg/auth/scram.ts"
import { rfcExchange, ScramServer, storedPasswords } from "../../src/pg/auth/testing.ts"

const { password, first, challenge, final } = rfcExchange
const example = scramProof(password, Buffer.from(first), Buffer.from(challenge))
console.log(example.response.toString("utf8"))
checkServerSignature(example.serverSignature, Buffer.from(final))
console.log("The server signature is right")
try {
  checkServerSignature(Buffer.alloc(32), Buffer.from(final))
} catch (error) {
  console.log(error instanceof AuthenticationError ? error.problem : "not an AuthenticationError")
}

for (const { password: typed, stored } of storedPasswords) {
  const server = new ScramServer(stored)
  const message = scramFirstMessage("abc")
  const proof = scramProof(typed, message, server.challenge(message))
  const answer = server.final(proof.response)
  console.log(JSON.stringify(saslprep(typed)), answer?.toString("utf8") ?? "wrong password")
}
console.log(md5Password("zoé", "s3crét ☃", Buffer.from([0x01, 0xff, 0x00, 0x80])))
console.log(new Set([scramNonce(), scramNonce()]).size, "different nonces")

const login = new Authenticator("ada", new Secret("pencil"), "abc")
const request = { type: "authenticationSasl", mechanisms: ["SCRAM-SHA-256"] } as const
console.log(login.answer(request)?.toString("latin1").slice(5))
try {
  login.answer({ type: "authenticationOk" })
} catch (error) {
  console.log(error instanceof AuthenticationError ? error.problem : "not an AuthenticationError")
}
