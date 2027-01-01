import assert from "node:assert/strict"
import { connect, type Socket } from "node:net"
import { test } from "node:test"
import { framed } from "../../../../test/helpers/fake-mysql.ts"
import { listen } from "../../../../test/helpers/servers.ts"
import { ConnectionError } from "../../../core/index.ts"
import { ProtocolViolation } from "./bytes.ts"
import { Channel } from "./channel.ts"
import { largestPacket } from "./packets.ts"

/** A channel, and the other end of its socket. */
async function pair(): Promise<{ channel: Channel; server: Socket }> {
  let accept = (_: Socket) => {}
  const accepted = new Promise<Socket>((resolve) => {
    accept = resolve
  })
  const socket = connect(await listen((other) => accept(other)), "127.0.0.1")
  const server = await accepted
  return { channel: new Channel(socket, 1), server }
}

/** Resolves with the first `length` bytes that a socket receives. */
function receive(socket: Socket, length: number): Promise<Buffer> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let size = 0
    socket.on("data", (chunk: Buffer) => {
      chunks.push(chunk)
      size += chunk.length
      if (size >= length) {
        resolve(Buffer.concat(chunks))
      }
    })
  })
}

test("packets are found whatever the chunks they come in", async () => {
  const { channel, server } = await pair()
  const bytes = Buffer.concat([
    framed(Buffer.from("one"), 1),
    framed(Buffer.alloc(0), 2),
    framed(Buffer.from("three"), 3),
  ])
  for (const size of [1, 2, 5, bytes.length]) {
    const packets: string[] = []
    const answer = channel.exchange(Buffer.from("?"), (packet) => {
      packets.push(packet.toString())
      return packets.length === 3
    })
    for (let at = 0; at < bytes.length; at += size) {
      server.write(bytes.subarray(at, at + size))
      await new Promise((resolve) => setImmediate(resolve))
    }
    await answer
    assert.deepEqual(packets, ["one", "", "three"], `chunks of ${size}`)
  }
  await channel.close()
})

test("a message of exactly one full packet is followed by an empty one, both ways", async () => {
  const { channel, server } = await pair()
  const message = Buffer.alloc(largestPacket, 1)
  const length = message.length + 8
  const received = receive(server, length)
  let size = 0
  const answer = channel.run(3, message.subarray(1), (packet) => {
    size = packet.length
    return true
  })
  const sent = await received
  assert.equal(sent.length, length)
  assert.deepEqual([...sent.subarray(0, 5)], [0xff, 0xff, 0xff, 0, 3])
  assert.deepEqual([...sent.subarray(-4)], [0, 0, 0, 1])
  server.write(framed(message, 2))
  server.write(framed(Buffer.alloc(0), 3))
  await answer
  assert.equal(size, largestPacket)
  await channel.close()
})

test("one request at a time, and an error of its handler leaves the channel usable", async () => {
  const { channel, server } = await pair()
  const fails = channel.exchange(Buffer.from("?"), () => {
    throw new Error("refused")
  })
  const rejected = assert.rejects(fails, /^Error: refused$/)
  await assert.rejects(
    channel.exchange(Buffer.from("?"), () => true),
    /still waiting/,
  )
  server.write(framed(Buffer.from("!"), 1))
  await rejected
  const next = channel.exchange(Buffer.from("?"), () => true)
  server.write(framed(Buffer.from("!"), 1))
  await next
  assert.equal(channel.ended, false)
  await channel.close()
  assert.equal(channel.ended, true)
})

test("an answer that is not understood ends the connection", async () => {
  const { channel, server } = await pair()
  const fails = channel.exchange(Buffer.from("?"), () => {
    throw new ProtocolViolation("The server sent a message that is cut.")
  })
  server.write(framed(Buffer.from("!"), 1))
  await assert.rejects(fails, (error) => {
    assert.ok(error instanceof ConnectionError, String(error))
    assert.equal(error.problem, "protocol")
    return true
  })
  await channel.gone
  assert.throws(() => channel.checkOpen(), ConnectionError)
})
