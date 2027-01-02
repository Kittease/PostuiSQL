// Runs native executables and compares them with the same programs run by Node: the app, built
// by npm run build, and small programs built here, for tui and for the cryptography of logins. When
// TEST_DATABASE_URL is set, another one connects to that server and runs a query.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { resolve } from "node:path"
import manifest from "../package.json" with { type: "json" }
import { rfcExchange } from "../src/pg/auth/testing.ts"
import { authBinaryPath, binaryPath, connectionBinaryPath, tuiBinaryPath } from "./paths.ts"
import { foldersIn } from "./source-names.ts"

/**
 * A home directory with profiles, so that the ones of the user are never read. The programs also run
 * in it: the search for the `.postuisql` of a repository ends at the home directory, while from the
 * checkout it would go up to the real one, and take it for a repository.
 */
const home = resolve("test/fixtures/home")
const main = resolve("src/main.ts")

function run(command: string, args: string[], input = "") {
  const { status, stdout, stderr, error } = spawnSync(command, args, {
    cwd: home,
    encoding: "utf8",
    env: { ...process.env, HOME: home, USERPROFILE: home },
    input,
    // A busy machine can take many seconds to start a program.
    timeout: 120_000,
  })
  if (error) {
    throw new Error(`Could not run ${command}: ${error.message}. Run npm run build first.`)
  }
  return { status, stdout, stderr }
}

/** Command lines and the exit code each must end with. */
const scenarios: [status: number, ...args: string[]][] = [
  [0, "--version"],
  [0, "--help"],
  [0, "commands", "--help"],
  [0, "commands"],
  [0, "commands", "--format", "json"],
  [0, "commands", "--format=csv", "--no-color"],
  [0, "agent-guide"],
  [0, "agent-guide", "--format", "json"],
  [2],
  [2, "profiles", "show", "closd"],
  [2, "commands", "--project-dir", "/missing/project"],
  [3, "schema", "list", "closed"],
  [3, "query", "closed", "SELECT 1"],
  [2, "query", "closed", "-"],
  [2, "query", "closed", "--file", "/missing/query.sql"],
  [4, "query", "closed", "DELETE FROM orders"],
  [0, "snippets", "list", "--format", "json"],
  [0, "snippets", "show", "sales/last"],
  [2, "snippets", "run", "sales/last"],
  [3, "snippets", "run", "sales/last", "--profile", "closed"],
  [0, "reports", "list"],
  [0, "reports", "show", "shop", "--format", "json"],
  [3, "reports", "run", "shop", "--profile", "closed"],
  [2, "comands"],
  [2, "--demo"],
  [2, "--demo", "shop"],
  [2, "--demo", "--theme", "ligth"],
  [2, "commands", "--formt", "json"],
  [2, "commands", "--format", "xml"],
  [2, "postgres://me:secret@localhost/shop"],
]

for (const [status, ...args] of scenarios) {
  const native = run(resolve(binaryPath), args)
  assert.equal(native.status, status, `${args.join(" ")}: ${native.stderr}`)
  assert.deepEqual(native, run(process.execPath, [main, ...args]))
  assert.equal(native[status === 0 ? "stderr" : "stdout"], "", args.join(" "))
  assert.doesNotMatch(native.stderr, /secret/)
  if (args[0] === "--version") {
    assert.equal(native.stdout, `${manifest.version}\n`)
  }
}

// Nobody must learn from the executable who built it, nor may its size depend on where: an
// `import.meta` in the app, other than in the `new URL` that `fork` takes, would bring a path back.
assert.deepEqual(foldersIn(binaryPath, resolve(".")), [], "folders that the executable names")

// This one also reports a mistake of the file, on stderr.
const profiles = run(resolve(binaryPath), ["profiles", "list", "--format", "json"])
assert.deepEqual(profiles, run(process.execPath, [main, "profiles", "list", "--format", "json"]))
assert.equal(profiles.status, 0)
assert.match(profiles.stdout, /^\[\{"name":"closed","scope":"user","host":"127\.0\.0\.1","port":1,/)
assert.match(profiles.stderr, /^warning: .*read_onyl/)

/** Builds a program, checks that it runs as with Node, and returns what it prints. */
function buildAndRun(program: string, output: string, input = ""): string {
  const build = spawnSync(process.execPath, ["scripts/build.ts", program, output], {
    stdio: "inherit",
  })
  assert.equal(build.status, 0, `${program} does not build to native code. See the errors above.`)
  const native = run(resolve(output), [], input)
  assert.equal(native.status, 0, native.stderr)
  assert.deepEqual(native, run(process.execPath, [resolve(program)], input))
  return native.stdout
}

const tuiOutput = buildAndRun("test/fixtures/tui.ts", tuiBinaryPath, "shop-local\n")
for (const expected of ["Picked: customers", "Answer: shop-local", "Stopped"]) {
  assert.ok(tuiOutput.includes(expected), `The tui program did not print "${expected}".`)
}

const authOutput = buildAndRun("test/programs/auth.ts", authBinaryPath)
for (const expected of [
  rfcExchange.response,
  "The server signature is right\nserver-signature\n",
  '"café fin" v=',
  "md5fbc335dfe36f4390c423b5357811845f",
]) {
  assert.ok(authOutput.includes(expected), `The login program did not print "${expected}".`)
}

const passed = [`${binaryPath} ${manifest.version}`, tuiBinaryPath, authBinaryPath]
if (process.env.TEST_DATABASE_URL) {
  const output = buildAndRun("test/programs/connection.ts", connectionBinaryPath)
  assert.match(output, /^Connected to PostgreSQL \d.*\nSELECT 1: 42\n$/)
  passed.push(connectionBinaryPath)
} else {
  console.log("TEST_DATABASE_URL is not set: the smoke test does not connect to a server.")
}

console.log(`Smoke test passed: ${passed.join(", ")}`)
