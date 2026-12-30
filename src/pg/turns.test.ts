import assert from "node:assert/strict"
import { test } from "node:test"
import { isCancelled } from "../core/errors.ts"
import { Turns } from "./turns.ts"

test("callers go one at a time, in the order they came", async () => {
  const turns = new Turns()
  const order: string[] = []
  const work = async (name: string) => {
    const endTurn = await turns.take()
    order.push(`${name} starts`)
    await new Promise(setImmediate)
    order.push(`${name} ends`)
    endTurn()
  }
  await Promise.all([work("a"), work("b"), work("c")])
  assert.deepEqual(order, ["a starts", "a ends", "b starts", "b ends", "c starts", "c ends"])
})

test("a caller who gives up leaves the line at once and lets nobody pass", async () => {
  const turns = new Turns()
  const endFirst = await turns.take()
  const abort = new AbortController()
  const second = turns.take(abort.signal)
  let thirdStarted = false
  const third = turns.take(new AbortController().signal).then((endTurn) => {
    thirdStarted = true
    endTurn()
  })
  abort.abort()
  await assert.rejects(second, isCancelled)
  await new Promise(setImmediate)
  assert.equal(thirdStarted, false)
  endFirst()
  await third
  await assert.rejects(turns.take(abort.signal), isCancelled)
  ;(await turns.take())()
})
