import assert from "node:assert/strict"
import { test } from "node:test"
import { StandardInput, StandardOutput } from "./standard-streams.ts"

test("keys reach the last listener only, through a single one on stdin", (t) => {
  const before = process.stdin.listenerCount("data")
  t.after(() => {
    process.stdin.removeAllListeners("data")
    process.stdin.pause()
  })
  const input = new StandardInput()
  const received: string[] = []
  const listen = (name: string) =>
    input.on("data", (chunk) => {
      received.push(`${name} ${new TextDecoder().decode(chunk)}`)
    })
  listen("first")
  process.stdin.emit("data", Buffer.from("a"))
  input.off()
  process.stdin.emit("data", Buffer.from("b"))
  listen("second")
  process.stdin.emit("data", Buffer.from("c"))
  assert.deepEqual(received, ["first a", "second c"])
  assert.equal(process.stdin.listenerCount("data"), before + 1)
})

test("a resize reaches the last listener only, and the size is the one of now", (t) => {
  const before = process.stdout.listenerCount("resize")
  const { columns, rows } = process.stdout
  t.after(() => {
    process.stdout.removeAllListeners("resize")
    process.stdout.columns = columns
    process.stdout.rows = rows
  })
  const output = new StandardOutput()
  const sizes: string[] = []
  const listen = () => output.on("resize", () => sizes.push(`${output.columns}x${output.rows}`))
  const resize = (width: number, height: number) => {
    process.stdout.columns = width
    process.stdout.rows = height
    process.stdout.emit("resize")
  }
  listen()
  resize(80, 24)
  output.off()
  resize(90, 25)
  listen()
  resize(100, 30)
  assert.deepEqual(sizes, ["80x24", "100x30"])
  assert.equal(process.stdout.listenerCount("resize"), before + 1)
})
