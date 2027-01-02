import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { test } from "node:test"
import { isRunning } from "../../scripts/slots.ts"
import { endProcess } from "./processes.ts"

test("a process is ended, and one that is already gone is no error", async () => {
  const child = spawn(process.execPath, ["--eval", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
  })
  const ended = once(child, "exit")
  const pid = child.pid ?? 0
  assert.ok(isRunning(pid))
  endProcess(pid)
  await ended
  endProcess(pid)
  assert.ok(!isRunning(pid))
})

test("another error than a process that is gone is thrown", (t) => {
  const refused = Object.assign(new Error("kill EPERM"), { code: "EPERM" })
  t.mock.method(process, "kill", () => {
    throw refused
  })
  assert.throws(() => endProcess(process.pid), refused)
})

test("no process is no error, and does not end our own group", (t) => {
  const { mock } = t.mock.method(process, "kill", () => true)
  endProcess(0)
  assert.equal(mock.callCount(), 0)
})
