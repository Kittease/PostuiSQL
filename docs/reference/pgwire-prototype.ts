import * as net from "node:net"
import * as tls from "node:tls"
import { createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto"
import { readFileSync } from "node:fs"

type Column = { name: string; oid: number }
type Result = { columns: Column[]; rows: (string | null)[][]; tag: string }
type Msg = { type: string; body: Buffer }

class PgError extends Error {
  code: string
  constructor(message: string, code: string) {
    super(message)
    this.code = code
  }
}

function cstr(s: string): Buffer {
  return Buffer.concat([Buffer.from(s, "utf8"), Buffer.from([0])])
}
function int32(n: number): Buffer {
  const b = Buffer.alloc(4)
  b.writeInt32BE(n, 0)
  return b
}
function int16(n: number): Buffer {
  const b = Buffer.alloc(2)
  b.writeInt16BE(n, 0)
  return b
}
function frame(type: string, body: Buffer): Buffer {
  return Buffer.concat([Buffer.from(type, "latin1"), int32(body.length + 4), body])
}
function hmac(key: Buffer, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest()
}

export class Wire {
  socket: net.Socket
  chunk: Buffer = Buffer.alloc(0)
  queue: Msg[] = []
  waiter: (() => void) | null = null
  failure: Error | null = null
  pid = 0
  secret = 0

  constructor(socket: net.Socket) {
    this.socket = socket
    socket.on("data", (d: Buffer) => this.feed(d))
    socket.on("error", (e: Error) => {
      this.failure = e
      this.wake()
    })
    socket.on("close", () => {
      if (this.failure === null) this.failure = new Error("connection closed")
      this.wake()
    })
  }
  wake(): void {
    const w = this.waiter
    this.waiter = null
    if (w !== null) w()
  }
  feed(d: Buffer): void {
    this.chunk = this.chunk.length === 0 ? d : Buffer.concat([this.chunk, d])
    let at = 0
    while (this.chunk.length - at >= 5) {
      const len = this.chunk.readInt32BE(at + 1)
      if (this.chunk.length - at < len + 1) break
      this.queue.push({ type: String.fromCharCode(this.chunk[at]), body: this.chunk.subarray(at + 5, at + 1 + len) })
      at += len + 1
    }
    this.chunk = this.chunk.subarray(at)
    this.wake()
  }
  async next(): Promise<Msg> {
    while (this.queue.length === 0) {
      if (this.failure !== null) throw this.failure
      await new Promise<void>((resolve) => {
        this.waiter = () => resolve()
      })
    }
    const m = this.queue.shift()
    if (m === undefined) throw new Error("empty queue")
    return m
  }
  parseError(body: Buffer): PgError {
    let message = ""
    let code = ""
    let at = 0
    while (at < body.length && body[at] !== 0) {
      const field = String.fromCharCode(body[at])
      const end = body.indexOf(0, at + 1)
      const value = body.toString("utf8", at + 1, end)
      if (field === "M") message = value
      if (field === "C") code = value
      at = end + 1
    }
    return new PgError(message, code)
  }
  async expectAuth(): Promise<{ kind: number; rest: Buffer }> {
    const m = await this.next()
    if (m.type === "E") throw this.parseError(m.body)
    if (m.type !== "R") throw new Error(`unexpected ${m.type}`)
    return { kind: m.body.readInt32BE(0), rest: m.body.subarray(4) }
  }
  async startup(user: string, password: string, database: string): Promise<void> {
    const params = Buffer.concat([int32(196608), cstr("user"), cstr(user), cstr("database"), cstr(database), Buffer.from([0])])
    this.socket.write(Buffer.concat([int32(params.length + 4), params]))
    const first = await this.expectAuth()
    if (first.kind === 10) await this.scram(password)
    else if (first.kind !== 0) throw new Error(`auth kind ${first.kind} unsupported`)
    for (;;) {
      const m = await this.next()
      if (m.type === "E") throw this.parseError(m.body)
      if (m.type === "K") {
        this.pid = m.body.readInt32BE(0)
        this.secret = m.body.readInt32BE(4)
      }
      if (m.type === "Z") return
    }
  }
  async scram(password: string): Promise<void> {
    const nonce = randomBytes(18).toString("base64")
    const bare = `n=,r=${nonce}`
    const initial = Buffer.from(`n,,${bare}`, "utf8")
    this.socket.write(frame("p", Buffer.concat([cstr("SCRAM-SHA-256"), int32(initial.length), initial])))
    const cont = await this.expectAuth()
    if (cont.kind !== 11) throw new Error("expected SASLContinue")
    const server = cont.rest.toString("utf8")
    const attrs = new Map<string, string>()
    for (const part of server.split(",")) attrs.set(part.slice(0, 1), part.slice(2))
    const r = attrs.get("r") ?? ""
    if (!r.startsWith(nonce)) throw new Error("bad server nonce")
    const salted = pbkdf2Sync(password, Buffer.from(attrs.get("s") ?? "", "base64"), Number(attrs.get("i")), 32, "sha256")
    const clientKey = hmac(salted, "Client Key")
    const stored = createHash("sha256").update(clientKey).digest()
    const noProof = `c=biws,r=${r}`
    const auth = `${bare},${server},${noProof}`
    const sig = hmac(stored, auth)
    const proof = Buffer.alloc(32)
    for (let i = 0; i < 32; i++) proof[i] = clientKey[i] ^ sig[i]
    this.socket.write(frame("p", Buffer.from(`${noProof},p=${proof.toString("base64")}`, "utf8")))
    const fin = await this.expectAuth()
    if (fin.kind !== 12) throw new Error("expected SASLFinal")
    const expected = hmac(hmac(salted, "Server Key"), auth)
    if (!timingSafeEqual(expected, Buffer.from(fin.rest.toString("utf8").slice(2), "base64"))) throw new Error("bad server signature")
    const ok = await this.expectAuth()
    if (ok.kind !== 0) throw new Error("auth not ok")
  }
  async collect(): Promise<Result> {
    const result: Result = { columns: [], rows: [], tag: "" }
    let error: PgError | null = null
    for (;;) {
      const m = await this.next()
      if (m.type === "T") {
        let at = 2
        const n = m.body.readInt16BE(0)
        for (let i = 0; i < n; i++) {
          const end = m.body.indexOf(0, at)
          result.columns.push({ name: m.body.toString("utf8", at, end), oid: m.body.readInt32BE(end + 7) })
          at = end + 19
        }
      } else if (m.type === "D") {
        const n = m.body.readInt16BE(0)
        const row: (string | null)[] = []
        let at = 2
        for (let i = 0; i < n; i++) {
          const len = m.body.readInt32BE(at)
          at += 4
          if (len < 0) row.push(null)
          else {
            row.push(m.body.toString("utf8", at, at + len))
            at += len
          }
        }
        result.rows.push(row)
      } else if (m.type === "C") result.tag = m.body.toString("utf8", 0, m.body.length - 1)
      else if (m.type === "E") error = this.parseError(m.body)
      else if (m.type === "Z") {
        if (error !== null) throw error
        return result
      }
    }
  }
  simple(sql: string): Promise<Result> {
    this.socket.write(frame("Q", cstr(sql)))
    return this.collect()
  }
  extended(sql: string, params: (string | null)[]): Promise<Result> {
    const values: Buffer[] = []
    for (const p of params) {
      if (p === null) values.push(int32(-1))
      else {
        const b = Buffer.from(p, "utf8")
        values.push(int32(b.length), b)
      }
    }
    this.socket.write(
      Buffer.concat([
        frame("P", Buffer.concat([cstr(""), cstr(sql), int16(0)])),
        frame("B", Buffer.concat([cstr(""), cstr(""), int16(0), int16(params.length), Buffer.concat(values), int16(0)])),
        frame("D", Buffer.concat([Buffer.from("P", "latin1"), cstr("")])),
        frame("E", Buffer.concat([cstr(""), int32(0)])),
        frame("S", Buffer.alloc(0)),
      ]),
    )
    return this.collect()
  }
  end(): void {
    this.socket.write(frame("X", Buffer.alloc(0)))
    this.socket.end()
  }
}

export function open(host: string, port: number): Promise<net.Socket> {
  return new Promise<net.Socket>((resolve, reject) => {
    const s = net.connect({ host, port })
    s.once("error", (e: Error) => reject(e))
    s.once("connect", () => resolve(s))
  })
}
async function openTls(host: string, port: number, ca: string): Promise<net.Socket> {
  const raw = await open(host, port)
  raw.write(Buffer.concat([int32(8), int32(80877103)]))
  const answer = await new Promise<string>((resolve) => {
    raw.once("data", (d: Buffer) => resolve(d.toString("latin1")))
  })
  if (answer !== "S") throw new Error(`server refused TLS: ${answer}`)
  return new Promise<net.Socket>((resolve, reject) => {
    const t = tls.connect({ socket: raw, servername: "localhost", ca })
    t.once("error", (e: Error) => reject(e))
    t.once("secureConnect", () => {
      console.log("tls", t.authorized, t.getProtocol())
      resolve(t)
    })
  })
}
async function cancel(host: string, port: number, pid: number, secret: number): Promise<void> {
  const s = await open(host, port)
  s.end(Buffer.concat([int32(16), int32(80877102), int32(pid), int32(secret)]))
}

async function session(w: Wire, label: string): Promise<void> {
  await w.startup("postgres", "spike", "postgres")
  console.log(label, "simple", JSON.stringify(await w.simple(`select 1 as n, now() as t, '{"a":1}'::jsonb as j`)))
  console.log(label, "extended", JSON.stringify(await w.extended("select $1::int + 1 as n, $2::text as s, $3::text as z", ["41", "héllo", null])))
  try {
    await w.simple("select nope")
  } catch (e) {
    if (e instanceof PgError) console.log(label, "error", e.code, e.message)
    else throw e
  }
  const started = Date.now()
  const slow = w.simple("select pg_sleep(10)")
  setTimeout(() => {
    void cancel("127.0.0.1", 55432, w.pid, w.secret)
  }, 200)
  try {
    await slow
  } catch (e) {
    if (e instanceof PgError) console.log(label, "cancel", e.code, e.message, Date.now() - started < 3000)
    else throw e
  }
  const t0 = performance.now()
  const big = await w.simple("select i, md5(i::text), i * 1.5 from generate_series(1, 200000) i")
  console.log(label, "200k rows", big.rows.length, big.rows[199999].join("|"), big.tag, `${Math.round(performance.now() - t0)}ms`)
}

