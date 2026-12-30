// Proves that the configuration code compiles without Node islands and works the same once native.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))
const program = join("test", "programs", "config.ts")

test("the configuration code gives the same results natively and with Node", (t) => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "postuisql-")))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const executable = join(directory, "config.exe")
  const build = spawnSync(process.execPath, ["scripts/build.ts", program, executable], {
    cwd: root,
    encoding: "utf8",
  })
  assert.equal(build.status, 0, build.stdout + build.stderr)
  // scriptc can succeed and still report statements that throw, or behave differently from Node.
  assert.doesNotMatch(build.stdout + build.stderr, /defer|warning/)

  // Both runs see the same paths: a repository inside a home directory, without user files yet.
  const home = join(directory, "home")
  const run = (command: string, args: string[]) => {
    rmSync(home, { recursive: true, force: true })
    mkdirSync(join(home, "shop", ".postuisql"), { recursive: true })
    const { status, stdout, stderr } = spawnSync(command, args, {
      cwd: join(home, "shop"),
      env: { ...process.env, HOME: home, USERPROFILE: home },
      encoding: "utf8",
    })
    return { status, stdout, stderr }
  }
  const expected = run(process.execPath, [join(root, program)])
  assert.equal(expected.status, 0, expected.stderr)
  assert.match(expected.stdout, /TomlError 2 5 profiles\.toml:2:5: nope is not a value/)
  // Four notations, one level past the limit and far past it.
  const refused = expected.stdout.match(/^true nested\.toml:2:\d+: This is nested too deep\./gm)
  assert.equal(refused?.length, 8)
  assert.deepEqual(run(executable, []), expected)
})
