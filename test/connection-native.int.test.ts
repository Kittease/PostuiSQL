// Runs the integration tests of the connection, the catalog, editability and the DDL again, compiled
// to native executables.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type TestContext, test } from "node:test"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))

for (const file of [
  "src/pg/connection.int.test.ts",
  "src/pg/statement.int.test.ts",
  "src/pg/cancel.int.test.ts",
  "src/pg/portal.int.test.ts",
  "src/pg/read-only.int.test.ts",
  "src/pg/transaction.int.test.ts",
  "src/pg/reconnect.int.test.ts",
  "src/db/catalog.int.test.ts",
  "src/db/editability.int.test.ts",
  "src/db/ddl.int.test.ts",
]) {
  test(`${file} passes as a native executable`, (t) => runNatively(t, join(...file.split("/"))))
}

function runNatively(t: TestContext, file: string): void {
  const directory = mkdtempSync(join(tmpdir(), "postuisql-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const executable = join(directory, "connection.exe")
  const run = (command: string, args: string[]) => {
    const options = { cwd: root, encoding: "utf8", timeout: 120_000 } as const
    const { status, stdout, stderr } = spawnSync(command, args, options)
    return { status, output: stdout + stderr }
  }
  const build = run(process.execPath, ["scripts/build.ts", file, executable])
  assert.equal(build.status, 0, build.output)
  // scriptc can succeed and still report statements that throw, or behave differently from Node.
  assert.doesNotMatch(build.output, /defer|warning/)

  const { status, output } = run(executable, [])
  assert.equal(status, 0, output)
  assert.match(output, /pass [1-9]\d*\n/)
  assert.match(output, /fail 0\n/)
}
