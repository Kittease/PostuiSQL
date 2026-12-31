import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { Secret } from "../../core/index.ts"
import {
  encodePassword,
  encodeSaslInitialResponse,
  encodeSaslResponse,
} from "../protocol/encode.ts"
import type { BackendMessage } from "../protocol/messages.ts"
import { Authenticator } from "./authenticator.ts"
import { AuthenticationError, type AuthenticationProblem } from "./errors.ts"
import { md5Password } from "./md5.ts"
import { scramProof } from "./scram.ts"
import { ScramServer, storedPasswords } from "./testing.ts"

const ok: BackendMessage = { type: "authenticationOk" }
const cleartext: BackendMessage = { type: "authenticationCleartextPassword" }
const md5: BackendMessage = {
  type: "authenticationMd5Password",
  salt: Buffer.from([1, 255, 0, 128]),
}
const sasl: BackendMessage = {
  type: "authenticationSasl",
  mechanisms: ["SCRAM-SHA-256-PLUS", "SCRAM-SHA-256"],
}
const password = "s3crét ☃"

function authenticator(value: string | undefined = password): Authenticator {
  return new Authenticator("ada", new Secret(value), "abc")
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

test("a server that trusts us needs no answer and no password", () => {
  assert.equal(new Authenticator("ada", undefined).answer(ok), null)
})

test("a clear-text request gets the password as it is", () => {
  const login = authenticator()
  assert.deepEqual(login.answer(cleartext), encodePassword(password))
  assert.equal(login.answer(ok), null)
})

test("an MD5 request gets the hash for the user and the salt", () => {
  const login = authenticator()
  const hash = md5Password("ada", password, Buffer.from([1, 255, 0, 128]))
  assert.deepEqual(login.answer(md5), encodePassword(hash))
  assert.equal(login.answer(ok), null)
})

test("messages about something else need no answer", () => {
  const login = authenticator()
  assert.equal(login.answer({ type: "parameterStatus", name: "TimeZone", value: "UTC" }), null)
  assert.ok(login.answer(cleartext))
})

describe("SCRAM", () => {
  const [example] = storedPasswords
  assert.ok(example)
  const first = Buffer.from("n,,n=,r=abc")

  /** Logs in up to the last message of the server, which is returned without being given. */
  function upToFinal() {
    const login = authenticator(example?.password)
    const server = new ScramServer(example?.stored ?? "")
    assert.deepEqual(login.answer(sasl), encodeSaslInitialResponse("SCRAM-SHA-256", first))
    const data = server.challenge(first)
    const { response } = scramProof(example?.password ?? "", first, data)
    assert.deepEqual(
      login.answer({ type: "authenticationSaslContinue", data }),
      encodeSaslResponse(response),
    )
    const final = server.final(response)
    assert.ok(final)
    return { login, final }
  }

  test("a login goes through all the steps", () => {
    const { login, final } = upToFinal()
    assert.equal(login.answer({ type: "authenticationSaslFinal", data: final }), null)
    assert.equal(login.answer(ok), null)
  })

  test("a server with a wrong signature is rejected", () => {
    const { login } = upToFinal()
    const data = Buffer.from(`v=${Buffer.alloc(32).toString("base64")}`)
    assert.throws(
      () => login.answer({ type: "authenticationSaslFinal", data }),
      fails("server-signature", /did not prove/),
    )
  })

  test("a server cannot skip its signature", () => {
    assert.throws(() => upToFinal().login.answer(ok), fails("protocol", /did not follow the steps/))
    const login = authenticator()
    login.answer(sasl)
    assert.throws(() => login.answer(ok), fails("protocol", /did not follow the steps/))
  })

  test("a server cannot ask for the password another way after starting SCRAM", () => {
    for (const request of [cleartext, md5, sasl]) {
      const login = authenticator()
      login.answer(sasl)
      assert.throws(() => login.answer(request), fails("protocol", /did not follow the steps/))
    }
  })

  test("a challenge or a signature that nothing asked for is rejected", () => {
    const data = Buffer.from("v=")
    for (const type of ["authenticationSaslContinue", "authenticationSaslFinal"] as const) {
      assert.throws(
        () => authenticator().answer({ type, data }),
        fails("protocol", /did not follow the steps/),
      )
    }
  })

  test("two logins do not use the same nonce", () => {
    const secret = new Secret(password)
    const answers = [1, 2].map(() => new Authenticator("ada", secret).answer(sasl))
    assert.notDeepEqual(answers[0], answers[1])
  })
})

test("a missing or empty password is reported before anything is sent", () => {
  for (const request of [cleartext, md5, sasl]) {
    for (const secret of [undefined, new Secret("")]) {
      assert.throws(
        () => new Authenticator("ada", secret).answer(request),
        fails("password-missing", /asks for the password of ada/),
      )
    }
  }
})

test("a method we do not have is named", () => {
  const methods: [BackendMessage, RegExp][] = [
    [{ type: "authenticationKerberosV5" }, /Kerberos V5/],
    [{ type: "authenticationGss" }, /GSSAPI/],
    [{ type: "authenticationSspi" }, /SSPI/],
    [{ type: "authenticationSasl", mechanisms: ["OAUTHBEARER"] }, /OAUTHBEARER/],
  ]
  for (const [message, name] of methods) {
    assert.throws(() => authenticator().answer(message), fails("unsupported", name))
  }
})
