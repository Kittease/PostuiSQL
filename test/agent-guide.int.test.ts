// Runs every example of the guide, as `postuisql agent-guide` prints it, on a copy of the seed.
import assert from "node:assert/strict"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { delimiter, dirname, join } from "node:path"
import { describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { commands } from "../src/cli/commands/index.ts"
import { type CliResult, createCliProject } from "./helpers/cli.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { runInTerminal, withoutTerminal } from "./helpers/terminal.ts"

const db = createTestDatabase()
const cli = createCliProject("")
const { project } = cli
const guide = cli.run(["agent-guide"]).stdout

interface Block {
  readonly language: string
  readonly text: string
}

const blocks = [...guide.matchAll(/^```([^\n]*)\n(.*?)^```$/gms)].map(
  ([, language = "", text = ""]): Block => ({ language, text }),
)

interface Example extends CliResult {
  readonly command: string
}

/** Reads the command lines of a block and their answers. */
function examplesOf(text: string): Example[] {
  const examples: Example[] = []
  for (const line of text.trimEnd().split("\n")) {
    const last = examples.at(-1)
    if (line.startsWith("$ ")) {
      examples.push({ command: line.slice(2), status: 0, stdout: "", stderr: "" })
      continue
    }
    assert.ok(last, `An answer without a command: ${line}`)
    if (line.startsWith("[stderr] ")) {
      last.stderr += `${line.slice("[stderr] ".length)}\n`
    } else if (line.startsWith("[exit code] ")) {
      last.status = Number(line.slice("[exit code] ".length))
    } else {
      last.stdout += `${line}\n`
    }
  }
  return examples
}

function writeProjectFile(path: string, text: string): void {
  const file = join(project, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

/** The files that the guide shows, by the path in their first line. */
const files = new Map<string, string>()
for (const { language, text } of blocks) {
  if (language !== "console") {
    const path = /^(?:#|--) (\.postuisql\/\S+)\n/.exec(text)?.[1]
    assert.ok(path, `The first line must be the path of the file: ${text}`)
    files.set(path, text)
  }
}
for (const [path, text] of files) {
  writeProjectFile(path, text)
}

const profilesPath = ".postuisql/profiles.toml"
const shownProfiles = files.get(profilesPath) ?? ""
const { hostname, port, pathname } = new URL(db.url())
/** The profiles of the guide, on the server of the tests. */
const realProfiles = shownProfiles
  .replaceAll('"localhost"', `"${hostname}"`)
  .replaceAll("5432", port)
  .replaceAll('"shop"', `"${pathname.slice(1)}"`)
  .replaceAll('"ada"', '"postuisql"')

/** What a reader calls `postuisql` runs the sources. */
const bin = join(cli.directory, "bin")
const main = fileURLToPath(new URL("../src/main.ts", import.meta.url))
mkdirSync(bin)
writeFileSync(join(bin, "postuisql"), `#!/bin/sh\nexec "${process.execPath}" "${main}" "$@"\n`, {
  mode: 0o755,
})

const env = {
  PATH: `${bin}${delimiter}${process.env.PATH}`,
  PGPASSWORD: "postuisql",
  NO_COLOR: "1",
}

function writeProfilesFor(command: string): void {
  // These only read the file, so they can print it as it is in the guide.
  const isLocal = command.startsWith("postuisql profiles ")
  writeProjectFile(profilesPath, isLocal ? shownProfiles : realProfiles)
}

/** Runs a command line as a script does: its output goes to a pipe. */
function runInPipe(command: string): CliResult {
  writeProfilesFor(command)
  return cli.runWith("sh", ["-c", `cd "${project}" || exit\n${command}`], env)
}

/** Runs a command line as a person does: its output goes to a terminal. */
async function runOnTerminal(command: string): Promise<CliResult> {
  writeProfilesFor(command)
  const errors = join(cli.directory, "stderr")
  const program = runInTerminal(["sh", "-c", `{ ${command}\n} 2>"${errors}"`], {
    cwd: project,
    env: cli.environment(env),
  })
  const status = await program.ended
  return { status, stdout: program.printed(), stderr: readFileSync(errors, "utf8") }
}

/** Writes an answer as in the guide: its directory, its user, and always the same time. */
function asShown({ status, stdout, stderr }: CliResult): CliResult {
  return {
    status,
    stdout: stdout.replaceAll(project, "/home/ada/shop"),
    stderr: stderr
      .replaceAll('user "postuisql"', 'user "ada"')
      .replace(/ in [\d.]+ m?s$/gm, " in 12 ms"),
  }
}

describe("each example of the guide answers what the guide says", () => {
  const examples = blocks
    .filter(({ language }) => language === "console")
    .flatMap(({ text }) => examplesOf(text))

  test("the guide has examples and files", () => {
    assert.ok(examples.length > 15)
    assert.equal(files.size, 3)
  })

  for (const { command, status, stdout, stderr } of examples) {
    test(command, { skip: withoutTerminal }, async () => {
      assert.deepEqual(asShown(await runOnTerminal(command)), { status, stdout, stderr })
    })

    test(`in a pipe: ${command}`, () => {
      // Only the count and the time are for a terminal.
      const told = command.includes(" --summary") ? stderr : stderr.replace(/^.* in 12 ms\n/gm, "")
      assert.deepEqual(asShown(runInPipe(command)), { status, stdout, stderr: told })
    })
  }
})

describe("each example that only --help shows answers what its definition says", () => {
  for (const { brief, examples = [] } of commands) {
    for (const { command, stdout, stderr = "", status = 0 } of brief === true ? examples : []) {
      test(command, { skip: withoutTerminal }, async () => {
        const answer = asShown(await runOnTerminal(command))
        assert.deepEqual(
          [answer.status, answer.stdout.trimEnd(), answer.stderr.trimEnd()],
          [status, stdout, stderr],
        )
      })
    }
  }
})
