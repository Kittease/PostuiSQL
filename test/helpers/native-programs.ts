// Compares what programs print with Node and as a native executable. The programs of a suite are the
// files of a directory of `test/programs/`, so adding one needs no other change. They are compiled
// together, because a build takes much longer than a run, and each runs in a process of its own.
//
// A program exports `run`, which prints, and `expected`, a list of texts that must be printed.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { after, before, describe, test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { readJobs } from "../../scripts/limits.ts"

const root = fileURLToPath(new URL("../..", import.meta.url))

/** How a program ended. */
export interface ProgramEnd {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

/** Runs a program without blocking, so that several can run at the same time. */
export type RunProgram = (command: string, args: readonly string[]) => Promise<ProgramEnd>

function runWith(options: { cwd: string; env?: NodeJS.ProcessEnv }): RunProgram {
  return (command, args) =>
    new Promise((done) => {
      const limits = { maxBuffer: 64 * 1024 * 1024 }
      const child = execFile(command, args, { ...options, ...limits }, (error, stdout, stderr) => {
        // Without an exit code, the program did not start or was stopped: the error says why.
        const reason = error !== null && child.exitCode === null ? error.message : ""
        done({ status: child.exitCode, stdout, stderr: stderr + reason })
      })
    })
}

/** Writes the program that runs the one named by its first argument. */
function writeEntry(suite: string, names: readonly string[], file: string): void {
  const imports = names.map(
    (name, index) => `import { run as run${index} } from "../../test/programs/${suite}/${name}.ts"`,
  )
  const runs = names.map((name, index) => `if (name === "${name}") await run${index}()`)
  const first = ['import "../../test/helpers/whole-runtime.ts"', ...imports]
  writeFileSync(file, `${[...first, "const [, , name] = process.argv", ...runs].join("\n")}\n`)
}

/**
 * Declares one test for each program of `test/programs/<suite>/`.
 *
 * @param options.where prepares the directory and the environment of a run, the same for both runs
 * of a program. It can copy the executable, when a program needs another one to run. By default, a
 * program runs in the repository.
 * @param options.warnings whether scriptc may warn that code can behave differently from Node. The
 * programs themselves can cause it, by passing an object as another type.
 */
export function compareNatively(
  suite: string,
  options: {
    where?: (name: string, executable: string) => { cwd: string; env?: NodeJS.ProcessEnv }
    warnings?: boolean
  } = {},
): void {
  const { where = () => ({ cwd: root }), warnings = false } = options
  const names = readdirSync(join(root, "test", "programs", suite))
    .filter((file) => file.endsWith(".ts"))
    .map((file) => basename(file, ".ts"))
    .sort()

  const concurrency = Math.min(4, readJobs() ?? 4)
  describe(`${suite}, natively and with Node`, { concurrency }, () => {
    // Below the repository, where scriptc finds tsconfig.json and the dependencies.
    let directory = ""
    let entry = ""
    let executable = ""
    let build: ProgramEnd = { status: null, stdout: "", stderr: "" }

    before(async () => {
      mkdirSync(join(root, "dist"), { recursive: true })
      directory = mkdtempSync(join(root, "dist", `programs-${suite}-`))
      entry = join(directory, "entry.ts")
      executable = join(directory, "program.exe")
      writeEntry(suite, names, entry)
      build = await runWith({ cwd: root })(process.execPath, [
        "scripts/build.ts",
        entry,
        executable,
      ])
    })
    after(() => rmSync(directory, { recursive: true, force: true }))

    test("there are programs", () => assert.ok(names.length > 0))

    for (const name of names) {
      test(`${name} prints the same`, async () => {
        const output = build.stdout + build.stderr
        assert.equal(build.status, 0, output)
        // scriptc can succeed and still report statements that throw, or do not behave as in Node.
        assert.doesNotMatch(output, warnings ? /defer/ : /defer|warning/)

        const file = pathToFileURL(join(root, "test", "programs", suite, `${name}.ts`)).href
        const { expected }: { expected: readonly string[] } = await import(file)
        const node = await runWith(where(name, executable))(process.execPath, [entry, name])
        assert.equal(node.status, 0, node.stderr)
        for (const text of expected) {
          assert.ok(node.stdout.includes(text), `${name} did not print "${text}".`)
        }
        const native = await runWith(where(name, executable))(executable, [name])
        if (native.stdout !== node.stdout || native.stderr !== node.stderr) {
          // Whole, because the assertion shortens long texts, and only CI has some of the systems.
          const { platform } = process
          console.log(`${platform}, ${name} with Node:\n${node.stdout}${node.stderr}`)
          console.log(`${platform}, ${name} natively:\n${native.stdout}${native.stderr}`)
        }
        assert.deepEqual(native, node)
      })
    }
  })
}
