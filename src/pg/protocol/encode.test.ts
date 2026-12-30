import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { RefusedError } from "../../core/errors.ts"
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
} from "./encode.ts"

/** Each message with its bytes, written by hand from the protocol documentation. */
const fixtures: [name: string, actual: Buffer, expected: string][] = [
  [
    "Startup",
    encodeStartup({ user: "ada", client_encoding: "UTF8" }),
    "\x00\x00\x00\x27\x00\x03\x00\x00user\0ada\0client_encoding\0UTF8\0\0",
  ],
  ["SSLRequest", encodeSslRequest(), "\x00\x00\x00\x08\x04\xd2\x16\x2f"],
  [
    "CancelRequest",
    encodeCancelRequest(258, Buffer.from([0xde, 0xad, 0xbe, 0xef])),
    "\x00\x00\x00\x10\x04\xd2\x16\x2e\x00\x00\x01\x02\xde\xad\xbe\xef",
  ],
  ["Password", encodePassword("s3cret"), "p\x00\x00\x00\x0bs3cret\0"],
  [
    "SASLInitialResponse",
    encodeSaslInitialResponse("SCRAM-SHA-256", Buffer.from("n,,n=,r=abc")),
    "p\x00\x00\x00\x21SCRAM-SHA-256\0\x00\x00\x00\x0bn,,n=,r=abc",
  ],
  ["SASLResponse", encodeSaslResponse(Buffer.from("c=biws")), "p\x00\x00\x00\x0ac=biws"],
  ["Query", encodeQuery("select 'é'"), "Q\x00\x00\x00\x10select '\xc3\xa9'\0"],
  ["Parse", encodeParse("", "select 1"), "P\x00\x00\x00\x10\0select 1\0\x00\x00"],
  [
    "Parse with a name and types, one above 2^31",
    encodeParse("s1", "select $1, $2", [23, 4294967295]),
    "P\x00\x00\x00\x1fs1\0select $1, $2\0\x00\x02\x00\x00\x00\x17\xff\xff\xff\xff",
  ],
  ["Bind without values", encodeBind("", "", []), "B\x00\x00\x00\x0c\0\0\x00\x00\x00\x00\x00\x00"],
  [
    "Bind with text, NULL, empty text and multi-byte text",
    encodeBind("p1", "s1", ["41", null, "", "é😀"]),
    "B\x00\x00\x00\x28p1\0s1\0\x00\x00\x00\x04" +
      "\x00\x00\x00\x0241\xff\xff\xff\xff\x00\x00\x00\x00\x00\x00\x00\x06\xc3\xa9\xf0\x9f\x98\x80" +
      "\x00\x00",
  ],
  ["Describe a statement", encodeDescribe("statement", "s1"), "D\x00\x00\x00\x08Ss1\0"],
  ["Describe a portal", encodeDescribe("portal", ""), "D\x00\x00\x00\x06P\0"],
  ["Execute", encodeExecute("p1", 500), "E\x00\x00\x00\x0bp1\0\x00\x00\x01\xf4"],
  ["Close a statement", encodeClose("statement", "s1"), "C\x00\x00\x00\x08Ss1\0"],
  ["Close a portal", encodeClose("portal", "p1"), "C\x00\x00\x00\x08Pp1\0"],
  ["Sync", encodeSync(), "S\x00\x00\x00\x04"],
  ["Flush", encodeFlush(), "H\x00\x00\x00\x04"],
  ["CopyFail", encodeCopyFail("no é"), "f\x00\x00\x00\x0ano \xc3\xa9\0"],
  ["Terminate", encodeTerminate(), "X\x00\x00\x00\x04"],
]

describe("encoders", () => {
  for (const [name, actual, expected] of fixtures) {
    test(name, () => {
      assert.equal(actual.toString("latin1"), expected)
    })
  }

  test("a null character is refused wherever it would end a text early", () => {
    const attempts = [
      () => encodeStartup({ user: "ada\0database\0other" }),
      () => encodeStartup({ "user\0": "ada" }),
      () => encodeQuery("select 1\0"),
      () => encodeParse("", "select 1\0"),
      () => encodeBind("p\0", "", []),
      () => encodeDescribe("portal", "p\0"),
    ]
    for (const attempt of attempts) {
      assert.throws(attempt, RefusedError)
    }
    assert.throws(
      () => encodePassword("hunter2\0"),
      (error) => error instanceof RefusedError && !error.message.includes("hunter2"),
    )
  })

  test("more parameters than the protocol can count are refused", () => {
    const values = new Array<string>(65535).fill("1")
    // The count follows the type, the length, two empty names and the count of format codes.
    assert.equal(encodeBind("", "", values).readUInt16BE(9), 65535)
    assert.throws(() => encodeBind("", "", [...values, "1"]), RefusedError)
    assert.throws(() => encodeParse("", "", new Array<number>(65536).fill(0)), RefusedError)
  })
})
