// Encodes one message of each kind and decodes every fixture, and prints the results.
// `test/protocol-native.test.ts` runs it with Node and as a native executable.
import { RefusedError } from "../../src/core/errors.ts"
import {
  encodeBind,
  encodeCancelRequest,
  encodeClose,
  encodeCopyFail,
  encodeDescribe,
  encodeExecute,
  encodeFlush,
  encodeParse,
  encodePassword,
  encodeQuery,
  encodeSaslInitialResponse,
  encodeSaslResponse,
  encodeSslRequest,
  encodeStartup,
  encodeSync,
  encodeTerminate,
} from "../../src/pg/protocol/encode.ts"
import { BackendParser } from "../../src/pg/protocol/parser.ts"
import { messageFixtures } from "../../src/pg/protocol/testing.ts"

const encoded = [
  encodeStartup({ user: "ada", client_encoding: "UTF8" }),
  encodeSslRequest(),
  encodeCancelRequest(258, Buffer.from([0xde, 0xad, 0xbe, 0xef])),
  encodePassword("s3cret"),
  encodeSaslInitialResponse("SCRAM-SHA-256", Buffer.from("n,,n=,r=abc")),
  encodeSaslResponse(Buffer.from("c=biws")),
  encodeQuery("select 'é'"),
  encodeParse("s1", "select $1, $2", [23, 4294967295]),
  encodeBind("p1", "s1", ["41", null, "", "é😀"]),
  encodeDescribe("statement", "s1"),
  encodeExecute("p1", 500),
  encodeClose("portal", "p1"),
  encodeSync(),
  encodeFlush(),
  encodeCopyFail("no é"),
  encodeTerminate(),
]
for (const bytes of encoded) {
  console.log(bytes.toString("hex"))
}
try {
  encodeQuery("select 1\0")
} catch (error) {
  console.log(error instanceof RefusedError ? error.message : "not a RefusedError")
}

/** Decodes the bytes in chunks of the given size and prints each message. */
function decode(bytes: Buffer, size: number): void {
  const parser = new BackendParser()
  for (let at = 0; at < bytes.length; at += size) {
    for (const message of parser.push(bytes.subarray(at, at + size))) {
      if (message.type === "protocolError") {
        const { messageType, fatal, message: text } = message.error
        console.log(messageType, fatal, text)
      } else {
        console.log(JSON.stringify(message))
      }
    }
  }
}

const stream = Buffer.concat(messageFixtures.map((fixture) => fixture.bytes))
for (const size of [1, 7, stream.length]) {
  decode(stream, size)
}
decode(Buffer.from("HTTP/1.1 400 Bad Request\r\n\r\n"), 4)
