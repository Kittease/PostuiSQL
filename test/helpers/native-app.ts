// The app as a native executable, for the tests that run it as its users do. Building it takes minutes
// on a small machine, so the test files of a run share one: the first that needs it builds it, and the
// others wait.
import { execFile } from "node:child_process"
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { buildLimit } from "../../scripts/limits.ts"
import { runDirectoryVariable } from "../../scripts/paths.ts"
import { takeSlot } from "../../scripts/slots.ts"

const root = fileURLToPath(new URL("../..", import.meta.url))

/**
 * How long the build of the app can take. It only catches a hang: on Linux, CI needs 80 to 150 s for
 * it alone, and was seen to need more than 300 s beside other tests.
 */
const limitMs = 600_000

/**
 * Runs a build, which is a script of Node with its arguments. Rejects when it fails, with what it
 * printed, and when it has not ended after `limit` milliseconds.
 */
export function runBuild(args: readonly string[], limit: number): Promise<void> {
  return new Promise((done, fail) => {
    const options = { cwd: root, timeout: limit, maxBuffer: 64 * 1024 * 1024 }
    execFile(process.execPath, args, options, (error, stdout, stderr) => {
      if (error === null) {
        done()
        return
      }
      const reason = error.killed
        ? `The build did not end in ${limit / 1000} seconds, so it was given up: it seems to hang.`
        : "The build failed."
      fail(new Error(`${reason}\n${stdout}${stderr}`))
    })
  })
}

/**
 * Returns the executable of a directory, after building it when it is not there. Of all the processes
 * that ask at the same time, one builds. When it fails, the others fail with the same message rather
 * than trying again.
 */
export async function buildOnce(
  directory: string,
  build: (output: string) => Promise<void>,
): Promise<string> {
  const executable = join(directory, "postuisql.exe")
  const failure = join(directory, "failure.txt")
  const queue = { slots: 1, directory: join(directory, "queue") }
  const giveBack = await takeSlot(queue, {
    describe: () => "Waiting for another test file, which builds the app.",
  })
  try {
    if (existsSync(failure)) {
      throw new Error(readFileSync(failure, "utf8"))
    }
    if (!existsSync(executable)) {
      // Under another name until it is whole.
      const output = join(directory, "building.exe")
      try {
        await build(output)
      } catch (error) {
        writeFileSync(failure, error instanceof Error ? error.message : String(error))
        throw error
      }
      renameSync(output, executable)
    }
  } finally {
    giveBack()
  }
  return executable
}

/**
 * Returns the path of the app, built from the sources as they are in this run.
 *
 * @param own a directory of the test file, for when it runs alone, without `scripts/test.ts`.
 */
export function nativeApp(own: string): Promise<string> {
  return buildOnce(process.env[runDirectoryVariable] || own, (output) =>
    runBuild(["scripts/build.ts", "src/main.ts", output], buildLimit(limitMs)),
  )
}
