// Exchanges and hashes shared by the tests and the smoke test.
import { createHash, createHmac } from "node:crypto"

/** The example of RFC 7677, section 3. */
export const rfcExchange = {
  password: "pencil",
  first: "n,,n=user,r=rOprNGfwEbeRWgbNEkqO",
  challenge:
    "r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096",
  response:
    "c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,p=dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=",
  final: "v=6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=",
}

/**
 * The same exchange with the other two headers, computed with the `hashlib` of Python. The login is
 * bound to `test/fixtures/tls/server.crt`, whose hash was made with OpenSSL.
 */
export const boundExchanges = {
  certificateHash: "8de15d4c33a1f11b3254a0096b85ee0907059f5bf3ba70ec30757a88f0995aca",
  notOffered: {
    response:
      "c=eSws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,p=FoqiHTtQEDE8lz1CdaEe3tK4mS+iMDTl77SPyDS53DY=",
    final: "v=dI4KpiQJwBr1+V+K6U1dA6l6I4I9DUNXWND4pcpRU3U=",
  },
  bound: {
    response:
      "c=cD10bHMtc2VydmVyLWVuZC1wb2ludCwsjeFdTDOh8RsyVKAJa4XuCQcFn1vzunDsMHV6iPCZWso=,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,p=LRPBs1CWdsnau5EFpLmceKo/lprZyUfUttgEDjP3FQk=",
    final: "v=t3IOPHm11OCmkbrmiNTCsgQ8JydH/ktdFkPtnaoa3F8=",
  },
}

/** Passwords with the hash PostgreSQL 18 stored for each (`pg_authid.rolpassword`). */
export const storedPasswords = [
  {
    password: "I\u00adX",
    normalised: "IX",
    stored:
      "SCRAM-SHA-256$4096:2y0szCbiSB0PjNNdJKBItw==$qz0P7viDAJEXAFHX9/xnk2wSILwYp3tugqbABLaSfe0=:1rse1N1f9DvaXr7C3bZeS4Kodzp15bW1PS2W6ykVL3o=",
  },
  {
    password: "cafe\u0301\u00a0\ufb01n",
    normalised: "café fin",
    stored:
      "SCRAM-SHA-256$4096:bAVeIMJajpAsHzYbgzoyZQ==$LXhd4sKuXMZH2ewkzc4O5hdAmJmcc1raGo17bOuk+mA=:0uSe4KO73DASib+seHWj7yKSZFq8tXDWETo5Xkf61VE=",
  },
  {
    password: "foo\u06271bar",
    normalised: "foo\u06271bar",
    stored:
      "SCRAM-SHA-256$4096:SVm5Sk0QCUg/vdJPNuhzVg==$mebV4i+1BP6MPqJhUf21AHsgeAxsmbZl17adxC/GdlA=:1TZMX3fOtgpiUBuRB2UML8M0/XcGanLzDRVGx8z4+6g=",
  },
]

/** The server side of one SCRAM exchange, for a hash as PostgreSQL stores it. */
export class ScramServer {
  readonly #salt: string
  readonly #iterations: string
  readonly #storedKey: Buffer
  readonly #serverKey: Buffer
  readonly #certificateHash: Buffer
  #header = ""
  #first = ""
  #challenge = ""

  /** `certificateHash` is the one of its own certificate, for a login that is bound to it. */
  constructor(stored: string, certificateHash: Buffer = Buffer.alloc(0)) {
    this.#certificateHash = certificateHash
    const [, parameters = "", keys = ""] = stored.split("$")
    const [iterations = "", salt = ""] = parameters.split(":")
    const [storedKey = "", serverKey = ""] = keys.split(":")
    this.#iterations = iterations
    this.#salt = salt
    this.#storedKey = Buffer.from(storedKey, "base64")
    this.#serverKey = Buffer.from(serverKey, "base64")
  }

  /** Answers the first message of the client. */
  challenge(first: Buffer): Buffer {
    const text = first.toString("utf8")
    const end = text.indexOf(",,") + 2
    this.#header = text.slice(0, end)
    this.#first = text.slice(end)
    const nonce = this.#first.slice(this.#first.indexOf("r=") + 2)
    this.#challenge = `r=${nonce}SERVER,s=${this.#salt},i=${this.#iterations}`
    return Buffer.from(this.#challenge)
  }

  /**
   * Answers the proof of the client, or returns null when the password is wrong or when the login is
   * bound to another certificate.
   */
  final(response: Buffer): Buffer | null {
    const [unproven = "", proof = ""] = response.toString("utf8").split(",p=")
    const isBound = this.#header.startsWith("p=")
    const binding = Buffer.concat([
      Buffer.from(this.#header),
      isBound ? this.#certificateHash : Buffer.alloc(0),
    ])
    if (!unproven.startsWith(`c=${binding.toString("base64")},`)) {
      return null
    }
    const exchange = `${this.#first},${this.#challenge},${unproven}`
    const signature = createHmac("sha256", this.#storedKey).update(exchange).digest()
    const key = Buffer.from(proof, "base64")
    for (let index = 0; index < key.length; index++) {
      key[index] = (key[index] ?? 0) ^ (signature[index] ?? 0)
    }
    if (!createHash("sha256").update(key).digest().equals(this.#storedKey)) {
      return null
    }
    const answer = createHmac("sha256", this.#serverKey).update(exchange).digest("base64")
    return Buffer.from(`v=${answer}`)
  }
}
