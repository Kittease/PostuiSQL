import assert from "node:assert/strict"
import { test } from "node:test"
import { systemClock } from "./clock.ts"

test("the system clock calls back after the delay, unless it is told not to", async () => {
  const calls: string[] = []
  const start = systemClock.now()
  const stop = systemClock.after(1, () => calls.push("stopped"))
  stop()
  await new Promise<void>((resolve) => {
    systemClock.after(20, () => {
      calls.push("called")
      resolve()
    })
  })
  assert.deepEqual(calls, ["called"])
  // A timer can be up to a millisecond early.
  assert.ok(systemClock.now() - start >= 19)
})
