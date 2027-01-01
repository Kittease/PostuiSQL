import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { Secret } from "../../core/index.ts"
import {
  encodePassword,
  encodeSaslInitialResponse,
  encodeSaslResponse,
} from "../protocol/encode.ts"
import type { BackendMessage } from "../protocol/messages.ts"
import { Authenticator, type BindingRules } from "./authenticator.ts"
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

describe("channel binding", () => {
  const [example] = storedPasswords
  assert.ok(example)
  const hash = Buffer.alloc(32, 7)
  const plain: BackendMessage = { type: "authenticationSasl", mechanisms: ["SCRAM-SHA-256"] }

  function login(rules: Partial<BindingRules>) {
    const binding = { mode: "prefer", encrypted: true, certificateHash: hash, ...rules } as const
    return new Authenticator("ada", new Secret(example?.password ?? ""), "abc", binding)
  }

  function opens(mechanism: string, header: string): Buffer {
    return encodeSaslInitialResponse(mechanism, Buffer.from(`${header}n=,r=abc`))
  }

  const bound = opens("SCRAM-SHA-256-PLUS", "p=tls-server-end-point,,")

  test("is used when the server offers it, and the login goes through", () => {
    for (const mode of ["prefer", "require"] as const) {
      const authenticator = login({ mode })
      assert.equal(authenticator.checksBinding, false)
      assert.deepEqual(authenticator.answer(sasl), bound)
      assert.equal(authenticator.checksBinding, true)
      const server = new ScramServer(example.stored, hash)
      const first = Buffer.from("p=tls-server-end-point,,n=,r=abc")
      const data = server.challenge(first)
      const { response } = scramProof(example.password, first, data, hash)
      assert.deepEqual(
        authenticator.answer({ type: "authenticationSaslContinue", data }),
        encodeSaslResponse(response),
      )
      const final = server.final(response)
      assert.ok(final)
      assert.equal(authenticator.answer({ type: "authenticationSaslFinal", data: final }), null)
      assert.equal(authenticator.checksBinding, false)
      assert.equal(authenticator.answer(ok), null)
      assert.equal(authenticator.warning, null)
    }
  })

  test("the server is told when it did not offer it, and only then", () => {
    const cases: [Partial<BindingRules>, BackendMessage, string][] = [
      [{}, plain, "y,,"],
      [{ mode: "disable" }, plain, "n,,"],
      [{ mode: "disable" }, sasl, "n,,"],
      [{ encrypted: false, certificateHash: null }, plain, "n,,"],
      [{ encrypted: false, certificateHash: null }, sasl, "n,,"],
      [{ certificateHash: null }, plain, "n,,"],
    ]
    for (const [rules, request, header] of cases) {
      const authenticator = login(rules)
      assert.deepEqual(authenticator.answer(request), opens("SCRAM-SHA-256", header))
      assert.equal(authenticator.checksBinding, header === "y,,")
      assert.equal(authenticator.warning, null)
    }
  })

  test("with a certificate that has no hash, the login goes on and says so", () => {
    const authenticator = login({ certificateHash: null })
    assert.deepEqual(authenticator.answer(sasl), opens("SCRAM-SHA-256", "n,,"))
    assert.match(authenticator.warning ?? "", /not bound to the certificate.*Ed25519/)
  })

  test("when it is required, nothing else is answered", () => {
    const refused = fails("channel-binding", /channel_binding=require.*channel_binding=prefer\.$/)
    for (const request of [ok, cleartext, md5, plain]) {
      assert.throws(() => login({ mode: "require" }).answer(request), refused)
    }
    for (const encrypted of [true, false]) {
      const rules: Partial<BindingRules> = { mode: "require", encrypted, certificateHash: null }
      assert.throws(() => login(rules).answer(sasl), refused)
    }
  })

  test("a server that only has the mechanism with binding is refused without it", () => {
    const only: BackendMessage = { type: "authenticationSasl", mechanisms: ["SCRAM-SHA-256-PLUS"] }
    assert.deepEqual(login({}).answer(only), bound)
    assert.throws(() => login({ mode: "disable" }).answer(only), fails("unsupported", /-PLUS/))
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
