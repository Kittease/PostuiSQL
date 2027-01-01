import assert from "node:assert/strict"
import { test } from "node:test"
import { errorPacket, fakeNonce, greetingPacket } from "../../../../test/helpers/fake-mysql.ts"
import { RefusedError } from "../../../core/index.ts"
import { lengthEncodedBytes, PacketReader, ProtocolViolation } from "./bytes.ts"
import {
  encodeExecute,
  encodeFetch,
  encodeLogin,
  encodeSettings,
  hasExtendedTypes,
  isRecentEnough,
  offersEncryption,
  readColumn,
  readDone,
  readError,
  readGreeting,
} from "./packets.ts"

const text = (value: string) => lengthEncodedBytes(Buffer.from(value, "utf8"))

test("a length takes as many bytes as it needs", () => {
  const sizes = [0, 250, 251, 65_535, 65_536, 16_777_215, 16_777_216]
  const headers = sizes.map((size) => {
    const encoded = lengthEncodedBytes(Buffer.alloc(size, 7))
    const reader = new PacketReader(encoded)
    assert.equal(reader.lengthEncodedBytes().length, size)
    assert.equal(reader.left, 0)
    return encoded.length - size
  })
  assert.deepEqual(headers, [1, 1, 3, 3, 4, 4, 9])
})

test("a message that is cut, or a length that means nothing, is refused", () => {
  const cut = [[], [0xfc, 1], [0xfd, 1, 2], [0xfe, 1, 2, 3, 4], [5, 1, 2], [0xfb], [0xff]]
  for (const bytes of cut) {
    const reader = new PacketReader(Buffer.from(bytes))
    assert.throws(() => reader.lengthEncodedBytes(), ProtocolViolation, String(bytes))
  }
})

test("the greeting gives the nonce without the zero at its end", () => {
  const greeting = readGreeting(greetingPacket({ plugin: "caching_sha2_password" }))
  assert.equal(greeting.version, "8.4.13")
  assert.equal(greeting.connectionId, 7)
  assert.deepEqual(greeting.nonce, fakeNonce)
  assert.equal(greeting.plugin, "caching_sha2_password")
  assert.equal(offersEncryption(greeting), false)
  assert.equal(offersEncryption(readGreeting(greetingPacket({ tls: "server" }))), true)
})

test("each thing that the client relies on is needed", () => {
  assert.equal(isRecentEnough(readGreeting(greetingPacket())), true)
  for (const without of [0x200, 0x8000, 0x80000, 0x1000000]) {
    assert.equal(isRecentEnough(readGreeting(greetingPacket({ without }))), false, String(without))
  }
})

test("the second field of MariaDB is read only when the server is not MySQL", () => {
  const withNames = (packet: Buffer) => {
    // After the version, the session, 8 bytes, a zero, two flags, 3 bytes, two flags, the length of
    // the nonce and 6 bytes.
    packet.writeUInt32LE(0x8, 1 + "8.4.13".length + 1 + 4 + 8 + 1 + 2 + 3 + 2 + 1 + 6)
    return readGreeting(packet)
  }
  assert.equal(hasExtendedTypes(withNames(greetingPacket())), false)
  assert.equal(hasExtendedTypes(withNames(greetingPacket({ without: 0x1 }))), true)
})

test("the login never allows local files or several statements, whatever the server offers", () => {
  const greeting = readGreeting(greetingPacket({ tls: "server" }))
  for (const encrypts of [false, true]) {
    for (const database of ["", "shop"]) {
      const settings = encodeSettings(greeting, encrypts, database)
      assert.equal(settings.length, 32)
      const flags = settings.readUInt32LE(0)
      assert.equal(flags & 0x80, 0)
      assert.equal(flags & 0x10000, 0)
      assert.equal((flags & 0x800) !== 0, encrypts)
      assert.equal((flags & 0x8) !== 0, database !== "")
    }
  }
})

test("the login has the names, the answer and the program", () => {
  const greeting = readGreeting(greetingPacket())
  const settings = encodeSettings(greeting, false, "shop")
  const packet = encodeLogin(greeting, settings, {
    user: "zoé",
    plugin: "mysql_native_password",
    answer: Buffer.from([1, 2, 3]),
    database: "shop",
    applicationName: "my program",
  })
  assert.deepEqual(packet.subarray(0, 32), settings)
  const reader = new PacketReader(packet, 32)
  assert.equal(reader.zeroText(), "zoé")
  assert.deepEqual([...reader.lengthEncodedBytes()], [1, 2, 3])
  assert.equal(reader.zeroText(), "shop")
  assert.equal(reader.zeroText(), "mysql_native_password")
  const attributes = new PacketReader(reader.lengthEncodedBytes())
  assert.equal(reader.left, 0)
  const names: string[] = []
  while (attributes.left > 0) {
    names.push(attributes.lengthEncodedText())
  }
  assert.deepEqual(names, ["_client_name", "PostuiSQL", "program_name", "my program"])
})

test("a name with a zero is refused, since the server would read another one", () => {
  const greeting = readGreeting(greetingPacket())
  const answer = Buffer.alloc(0)
  const login = { user: "ada\0", plugin: "", answer, database: "", applicationName: "" }
  const settings = encodeSettings(greeting, false, "")
  assert.throws(() => encodeLogin(greeting, settings, login), RefusedError)
})

test("an error is read with its state and without", () => {
  const error = readError(errorPacket(1064, "42000", "Near 'é'"))
  assert.deepEqual([error.number, error.sqlState, error.message], [1064, "42000", "Near 'é'"])
  const early = readError(errorPacket(1040, "", "Too many connections"))
  assert.deepEqual(
    [early.number, early.sqlState, early.message],
    [1040, "", "Too many connections"],
  )
})

test("the end of a statement and a column are read", () => {
  const done = readDone(Buffer.concat([Buffer.from([0, 0xfc, 44, 1, 0, 2, 0, 3, 0]), text("")]))
  assert.deepEqual([done.affectedRows, done.status, done.warnings], [300, 2, 3])

  const names = ["def", "shop", "c", "customers", "mail", "email"].map(text)
  const numbers = Buffer.from([12, 45, 0, 4, 1, 0, 0, 253, 1, 0, 0, 0, 0])
  const plain = readColumn(Buffer.concat([...names, numbers]), false)
  assert.deepEqual(plain, {
    schema: "shop",
    table: "c",
    originalTable: "customers",
    name: "mail",
    originalName: "email",
    extendedType: "",
    charset: 45,
    length: 260,
    type: 253,
    flags: 1,
    decimals: 0,
  })
  const extended = lengthEncodedBytes(Buffer.concat([Buffer.from([0]), text("uuid")]))
  assert.equal(readColumn(Buffer.concat([...names, extended, numbers]), true).extendedType, "uuid")
})

test("the values of a statement are sent apart from it, each as a text", () => {
  const values = ["a'b", null, "", "é", ...Array.from({ length: 5 }, () => null), "z"]
  const encoded = encodeExecute(258, values, true)
  const expected = [
    // The statement, the flag of a cursor, and how many times it runs.
    ...[2, 1, 0, 0, 1, 1, 0, 0, 0],
    // A bit for each NULL, and a byte that says that the types follow.
    ...[0b11110010, 0b00000001, 1],
    ...values.flatMap((value) => [value === null ? 6 : 253, 0]),
    ...[3, 0x61, 0x27, 0x62, 0, 2, 0xc3, 0xa9, 1, 0x7a],
  ]
  assert.deepEqual([...encoded], expected)
  assert.deepEqual([...encodeExecute(1, [], false)], [1, 0, 0, 0, 0, 1, 0, 0, 0])
  assert.deepEqual([...encodeFetch(1, 1000)], [1, 0, 0, 0, 0xe8, 3, 0, 0])
})
