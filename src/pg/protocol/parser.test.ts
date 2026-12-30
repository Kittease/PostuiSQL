import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { PgError } from "../../core/errors.ts"
import type { Notice } from "../../core/result.ts"
import { type BackendMessage, ProtocolError } from "./messages.ts"
import { BackendParser } from "./parser.ts"
import { messageFixtures } from "./testing.ts"

/** Feeds a new parser with the chunks and returns everything it yields. */
function parse(chunks: Iterable<Buffer>): BackendMessage[] {
  const parser = new BackendParser()
  const messages: BackendMessage[] = []
  for (const chunk of chunks) {
    messages.push(...parser.push(chunk))
  }
  return messages
}

/** Cuts bytes in chunks whose sizes are given by `nextSize`. */
function* cut(bytes: Buffer, nextSize: () => number): Generator<Buffer> {
  for (let at = 0; at < bytes.length; ) {
    const size = nextSize()
    yield bytes.subarray(at, at + size)
    at += size
  }
}

/** Numbers from 0 to 1 that are the same for the same seed, so that a failure can be replayed. */
function randomNumbers(seed: number): () => number {
  let state = seed
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

function message(type: string, body: Buffer): Buffer {
  const header = Buffer.alloc(5)
  header.write(type, "latin1")
  header.writeInt32BE(body.length + 4, 1)
  return Buffer.concat([header, body])
}

const ready = Buffer.from("Z\x00\x00\x00\x05I", "latin1")

describe("messages", () => {
  for (const { name, bytes, message: expected } of messageFixtures) {
    test(name, () => {
      // A second message proves that the parser stops exactly where the first one ends.
      const [actual, ...others] = parse([Buffer.concat([bytes, ready])])
      assert.deepEqual(others, [{ type: "readyForQuery", transactionState: "idle" }])
      if (expected) {
        assert.deepEqual(actual, expected)
      } else {
        assert.ok(actual?.type === "protocolError")
        assert.ok(actual.error instanceof ProtocolError)
        assert.equal(actual.error.messageType, bytes.toString("latin1", 0, 1))
        assert.equal(actual.error.fatal, false)
      }
    })
  }

  test("the fields of an error make a PgError, and those of a notice a Notice", () => {
    const reports = messageFixtures.map((fixture) => fixture.message)
    const error = reports.find((report) => report?.type === "errorResponse")
    assert.ok(error?.type === "errorResponse")
    const { code, position, line, message: text } = new PgError(error.fields)
    assert.deepEqual([code, position, line, text], ["23505", 15, 666, "clé en double"])
    const notice = reports.find((report) => report?.type === "noticeResponse")
    assert.ok(notice?.type === "noticeResponse")
    const { severity, hint }: Notice = notice.fields
    assert.deepEqual([severity, hint], ["NOTICE", null])
  })

  test("an unknown type is named in the error", () => {
    const [actual] = parse([message("v", Buffer.from("anything"))])
    assert.ok(actual?.type === "protocolError")
    assert.match(actual.error.message, /type "v", which PostuiSQL does not support/)
  })
})

describe("chunks", () => {
  const stream = Buffer.concat(messageFixtures.map((fixture) => fixture.bytes))
  const whole = parse([stream])

  test("the whole stream yields one message per fixture", () => {
    assert.equal(whole.length, messageFixtures.length)
  })

  test("one byte at a time gives the same messages", () => {
    assert.deepEqual(parse(cut(stream, () => 1)), whole)
  })

  test("two chunks give the same messages wherever the cut is", () => {
    for (let at = 0; at <= stream.length; at++) {
      assert.deepEqual(parse([stream.subarray(0, at), stream.subarray(at)]), whole, `cut at ${at}`)
    }
  })

  test("random messages in random chunks give the same messages", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const random = randomNumbers(seed)
      const picked = Array.from({ length: 40 }, () => {
        return messageFixtures[Math.floor(random() * messageFixtures.length)] ?? messageFixtures[0]
      })
      const bytes = Buffer.concat(picked.map((fixture) => fixture?.bytes ?? ready))
      const largest = 1 + Math.floor(random() * 100)
      // Sizes start at 0: an empty chunk must not matter.
      const chunks = cut(bytes, () => Math.floor(random() * (largest + 1)))
      assert.deepEqual(parse(chunks), parse([bytes]), `seed ${seed}`)
    }
  })

  test("each message comes with the chunk that completes it", () => {
    const parser = new BackendParser()
    assert.deepEqual(parser.push(ready.subarray(0, 5)), [])
    assert.equal(parser.push(Buffer.concat([ready.subarray(5), ready])).length, 2)
    assert.deepEqual(parser.push(Buffer.alloc(0)), [])
  })

  test("messages do not change when the chunk is reused", () => {
    const chunk = Buffer.from("K\x00\x00\x00\x0c\x00\x00\x01\x02\x01\x02\x03\x04", "latin1")
    const [actual] = parse([chunk])
    chunk.fill(0)
    assert.ok(actual?.type === "backendKeyData")
    assert.deepEqual([...actual.secretKey], [1, 2, 3, 4])
  })

  test("a big value in many chunks is joined once, not at every chunk", (t) => {
    const value = "é".repeat(4_000_000)
    const bytes = Buffer.from(value)
    const header = Buffer.alloc(6)
    header.writeInt16BE(1, 0)
    header.writeInt32BE(bytes.length, 2)
    const row = message("D", Buffer.concat([header, bytes]))
    const concat = t.mock.method(Buffer, "concat")
    const messages = parse(cut(row, () => 1000))
    assert.equal(concat.mock.callCount(), 1)
    assert.equal(messages.length, 1)
    assert.ok(messages[0]?.type === "dataRow" && messages[0].row[0] === value)
  })
})

describe("something that is not PostgreSQL", () => {
  const streams = {
    "an HTTP answer": Buffer.from("HTTP/1.1 400 Bad Request\r\n\r\n"),
    "a length below its own size": Buffer.from("Z\x00\x00\x00\x03I", "latin1"),
    "a negative length": Buffer.from("Z\xff\xff\xff\xffI", "latin1"),
  }
  for (const [name, bytes] of Object.entries(streams)) {
    test(`${name} is a fatal error that ends the stream`, () => {
      const parser = new BackendParser()
      const [first, second, ...others] = parser.push(Buffer.concat([ready, bytes, ready]))
      assert.equal(first?.type, "readyForQuery")
      assert.ok(second?.type === "protocolError")
      assert.equal(second.error.fatal, true)
      assert.match(second.error.message, /Check the host and the port/)
      assert.deepEqual(others, [])
      assert.deepEqual(parser.push(ready), [])
    })
  }
})

test("the module uses nothing but bytes: no socket, timer or other part of Node", () => {
  const directory = fileURLToPath(new URL(".", import.meta.url))
  const files = globSync("*.ts", { cwd: directory }).filter((file) => !file.endsWith(".test.ts"))
  assert.ok(files.length >= 5)
  for (const file of files) {
    const source = readFileSync(`${directory}/${file}`, "utf8")
    for (const [, target] of source.matchAll(/\bfrom\s+"(.+?)"|\bimport\(?\s*"(.+?)"/g)) {
      assert.match(target ?? "", /^\.\/|^\.\.\/\.\.\/core\//, `${file} imports ${target}`)
    }
    assert.doesNotMatch(source, /\b(setTimeout|setInterval|setImmediate|process|fetch)\b/, file)
  }
})
