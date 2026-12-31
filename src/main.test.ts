import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { runInTerminal, withoutTerminal } from "../test/helpers/terminal.ts"

const main = fileURLToPath(new URL("./main.ts", import.meta.url))
/** Where the program runs, so that it reads no file of the user: the search for a repository ends there. */
const home = fileURLToPath(new URL("../test/fixtures/home", import.meta.url))
const env = { ...process.env, HOME: home, USERPROFILE: home }
const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))

function run(...args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [main, ...args], {
    cwd: home,
    env,
    encoding: "utf8",
  })
  return { status, stdout, stderr }
}

test("--version prints the version from package.json", () => {
  assert.deepEqual(run("--version"), { status: 0, stdout: `${manifest.version}\n`, stderr: "" })
})

test("a command prints its data on stdout", () => {
  const { status, stdout, stderr } = run("commands", "--format", "json")
  assert.equal(status, 0)
  assert.equal(stderr, "")
  assert.ok(Array.isArray(JSON.parse(stdout)))
})

test("the interface does not start without a terminal", () => {
  const { status, stdout, stderr } = run()
  assert.equal(status, 2)
  assert.equal(stdout, "")
  assert.match(stderr, /needs a terminal/)
})

test("an unknown profile ends with 2 and the names there are", {
  skip: withoutTerminal,
}, async () => {
  const program = runInTerminal([process.execPath, main, "closd"], { cwd: home, env })
  assert.equal(await program.ended, 2)
  assert.match(
    program.output(),
    /There is no usable profile "closd"\. Did you mean "closed"\? Available profiles: closed\./,
  )
})
