import assert from "node:assert/strict"
import { test } from "node:test"
import { runTool, ToolError } from "./run-tool.ts"

test("passes the input on standard input and returns what the tool printed", async () => {
  const script = "process.stdin.pipe(process.stdout); console.error('note'); process.exitCode = 3"
  assert.deepEqual(await runTool(process.execPath, ["-e", script], "é✓\n"), {
    status: 3,
    stdout: "é✓\n",
    stderr: "note\n",
  })
})

test("survives a tool that ends without reading its input", async () => {
  const { status } = await runTool(process.execPath, ["-e", "0"], "x".repeat(1_000_000))
  assert.equal(status, 0)
})

test("reports a tool that is not installed", async () => {
  await assert.rejects(
    runTool("postuisql-no-such-tool", [], "s3cret"),
    (error) =>
      error instanceof ToolError &&
      error.failure === "not-found" &&
      !error.message.includes("s3cret"),
  )
})

test("stops a tool that does not answer in time", async () => {
  await assert.rejects(
    runTool(process.execPath, ["-e", "setInterval(() => {}, 1000)"], "s3cret", 200),
    (error) =>
      error instanceof ToolError &&
      error.failure === "timeout" &&
      !error.message.includes("s3cret"),
  )
})
