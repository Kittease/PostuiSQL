import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { AuthenticationError, type AuthenticationProblem } from "./errors.ts"
import {
  checkServerSignature,
  scramFirstMessage,
  scramHeaders,
  scramNonce,
  scramProof,
} from "./scram.ts"
import { boundExchanges, rfcExchange, ScramServer, storedPasswords } from "./testing.ts"

const { password, first, challenge, response, final } = rfcExchange

function prove(serverChallenge: string) {
  return scramProof(password, Buffer.from(first), Buffer.from(serverChallenge, "latin1"))
}

function fails(problem: AuthenticationProblem, message: RegExp) {
  return (error: unknown) => {
    assert.ok(error instanceof AuthenticationError)
    assert.equal(error.problem, problem)
    assert.match(error.message, message)
    assert.ok(!error.message.includes(password))
    return true
  }
}

test("the example of RFC 7677 gives the same messages", () => {
  const proof = prove(challenge)
  assert.equal(proof.response.toString(), response)
  assert.equal(`v=${proof.serverSignature.toString("base64")}`, final)
  checkServerSignature(proof.serverSignature, Buffer.from(final))
})

describe("channel binding", () => {
  const hash = Buffer.from(boundExchanges.certificateHash, "hex")

  for (const [name, header, binding, expected] of [
    ["not offered by the server", scramHeaders.notOffered, undefined, boundExchanges.notOffered],
    ["to the certificate", scramHeaders.bound, hash, boundExchanges.bound],
  ] as const) {
    test(`${name} is in the proof and in the signature of the server`, () => {
      const message = Buffer.from(first.replace("n,,", header))
      const proof = scramProof(password, message, Buffer.from(challenge), binding)
      assert.equal(proof.response.toString(), expected.response)
      checkServerSignature(proof.serverSignature, Buffer.from(expected.final))
    })
  }

  test("is the start of the first message", () => {
    assert.equal(
      scramFirstMessage("abc", scramHeaders.bound).toString(),
      "p=tls-server-end-point,,n=,r=abc",
    )
    assert.equal(scramFirstMessage("abc", scramHeaders.notOffered).toString(), "y,,n=,r=abc")
  })

  test("to the certificate of someone else is refused by the server", () => {
    const [{ password: typed, stored }] = storedPasswords as [(typeof storedPasswords)[number]]
    for (const [theirs, isAccepted] of [
      [hash, true],
      [Buffer.alloc(32), false],
    ] as const) {
      const server = new ScramServer(stored, theirs)
      const message = scramFirstMessage("abc", scramHeaders.bound)
      const proof = scramProof(typed, message, server.challenge(message), hash)
      assert.equal(server.final(proof.response) !== null, isAccepted)
    }
  })
})

test("the first message has no channel binding, no user, and a new nonce", () => {
  assert.equal(scramFirstMessage("abc").toString(), "n,,n=,r=abc")
  assert.match(scramNonce(), /^[A-Za-z0-9+/]{24}$/)
  assert.notEqual(scramNonce(), scramNonce())
})

describe("a password with non-ASCII characters matches the hash of PostgreSQL", () => {
  for (const { password: typed, normalised, stored } of storedPasswords) {
    for (const text of new Set([typed, normalised])) {
      test(JSON.stringify(text), () => {
        const server = new ScramServer(stored)
        const message = scramFirstMessage("abc")
        const proof = scramProof(text, message, server.challenge(message))
        const answer = server.final(proof.response)
        assert.ok(answer)
        checkServerSignature(proof.serverSignature, answer)
      })
    }
  }
})

describe("the last message of the server", () => {
  const expected = prove(challenge).serverSignature

  test("a wrong signature is rejected", () => {
    const wrong = Buffer.from(expected)
    wrong[31] = (wrong[31] ?? 0) ^ 1
    for (const signature of [wrong, expected.subarray(0, 31), Buffer.from("no")]) {
      assert.throws(
        () => checkServerSignature(expected, Buffer.from(`v=${signature.toString("base64")}`)),
        fails("server-signature", /did not prove that it knows your password/),
      )
    }
  })

  test("a refusal is reported", () => {
    assert.throws(
      () => checkServerSignature(expected, Buffer.from("e=other-error")),
      fails("protocol", /refused the login: other-error\./),
    )
  })

  test("an extension after the signature is ignored", () => {
    checkServerSignature(expected, Buffer.from(`${final},x=1`))
  })

  for (const text of ["", "v=", "v=%%%", final.slice(2), `x=1,${final}`]) {
    test(`${JSON.stringify(text)} cannot be read`, () => {
      assert.throws(
        () => checkServerSignature(expected, Buffer.from(text)),
        fails("protocol", /cannot read/),
      )
    })
  }
})

describe("the challenge of the server", () => {
  const nonce = "rOprNGfwEbeRWgbNEkqO+server"

  test("a nonce that does not start with ours is rejected", () => {
    for (const other of ["other", "rOprNGfwEbeRWgbNEkq"]) {
      assert.throws(() => prove(`r=${other},s=c2FsdA==,i=1`), fails("protocol", /another login/))
    }
  })

  test("an extension after the iterations is ignored but signed", () => {
    const plain = prove(`r=${nonce},s=c2FsdA==,i=1`)
    const extended = prove(`r=${nonce},s=c2FsdA==,i=1,x=\xff`)
    assert.notDeepEqual(extended.serverSignature, plain.serverSignature)
  })

  test("too many iterations are refused instead of freezing the program", () => {
    assert.throws(
      () => prove(`r=${nonce},s=c2FsdA==,i=2147483647`),
      fails("unsupported", /2147483647 times.*at most 10000000/),
    )
  })

  const unreadable = [
    "",
    `r=${nonce}`,
    `r=${nonce},s=c2FsdA==`,
    `r=${nonce},s=,i=1`,
    `r=${nonce},s=c2FsdA,i=1`,
    `r=${nonce},s=c2FsdA==,i=0`,
    `r=${nonce},s=c2FsdA==,i=-1`,
    `r=${nonce},s=c2FsdA==,i=1x`,
    `s=c2FsdA==,r=${nonce},i=1`,
    // An extension that a client must understand comes first (RFC 5802, section 5.1).
    `m=x,r=${nonce},s=c2FsdA==,i=1`,
  ]
  for (const text of unreadable) {
    test(`${JSON.stringify(text)} cannot be read`, () => {
      assert.throws(() => prove(text), fails("protocol", /cannot read/))
    })
  }
})
