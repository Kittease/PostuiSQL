// Proves that a program of the current folder never runs in place of the one of PATH. PostuiSQL is
// started inside repositories, and a cloned one can hold a program of any name.
//
// A harmless program, which prints the folder it is in, is in the current folder (`here`) and in a
// folder of PATH (`programs`) under the same names.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { after, before, describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { buildLimit } from "../scripts/limits.ts"
import { runBuild } from "./helpers/native-app.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const program = join(root, "test", "programs", "program-search.ts")
const windows = process.platform === "win32"
const extension = windows ? ".exe" : ""

const directory = realpathSync(mkdtempSync(join(tmpdir(), "postuisql-")))
const executable = join(directory, "search.exe")
const here = join(directory, "here")
const programs = join(directory, "programs")
after(() => rmSync(directory, { recursive: true, force: true }))

const editor = windows ? "notepad" : "vi"
const planted = {
  [here]: ["postuisql-tool", "ssh", editor, "cmd", "powershell", "node", "search"],
  [programs]: ["postuisql-tool", "ssh", editor],
}

before(async () => {
  await runBuild(["scripts/build.ts", program, executable], buildLimit(600_000))
  for (const [folder, names] of Object.entries(planted)) {
    mkdirSync(folder)
    for (const name of names) {
      copyFileSync(executable, join(folder, name + extension))
    }
  }
})

/** The environment, without what changes where programs are looked for. */
function environment(path: string, hasShell: boolean): NodeJS.ProcessEnv {
  const removed = ["PATH", "NODEFAULTCURRENTDIRECTORYINEXEPATH", ...(hasShell ? [] : ["COMSPEC"])]
  const kept = Object.entries(process.env).filter(([name]) => !removed.includes(name.toUpperCase()))
  return { ...Object.fromEntries(kept), PATH: path }
}

/** Starts a program from the folder `here`, and returns the name of the folder of the one that ran. */
function search(command: readonly string[], way: string, env: NodeJS.ProcessEnv): Promise<string> {
  const [file = "", ...args] = command
  // What the run before wrote.
  rmSync(join(here, "ssh.txt"), { force: true })
  return new Promise((done) => {
    const options = { cwd: here, env, timeout: 120_000 }
    execFile(file, [...args, "search", way], options, (error, stdout, stderr) => {
      done(stdout.trim() + stderr.trim() + (error === null ? "" : error.message))
    })
  })
}

const systemPath = process.env.PATH ?? ""
const clean = [programs, systemPath].join(delimiter)

interface Case {
  readonly name: string
  readonly way: string
  readonly path: string
  readonly hasShell: boolean
  readonly expected: string
  readonly onlyOn?: "windows" | "others"
}

const cases: readonly Case[] = [
  { name: "a tool", way: "tool", path: clean, hasShell: true, expected: "programs" },
  { name: "the ssh of a tunnel", way: "ssh", path: clean, hasShell: true, expected: "programs" },
  { name: "the editor", way: "editor", path: clean, hasShell: true, expected: "programs" },
  {
    name: "the editor of the system",
    way: "default editor",
    path: clean,
    hasShell: true,
    expected: "programs",
  },
  {
    name: "the shell of the editor, without ComSpec",
    way: "editor",
    path: clean,
    hasShell: false,
    expected: "programs",
    onlyOn: "windows",
  },
  {
    name: "PowerShell, for the clipboard and the keychain",
    way: "powershell",
    path: clean,
    hasShell: true,
    expected: "system",
    onlyOn: "windows",
  },
  { name: "PostuiSQL itself", way: "itself", path: clean, hasShell: true, expected: "itself" },
  // Someone who writes the current folder in PATH asks for it. Only on Windows do we not follow it.
  {
    name: "a tool, with a PATH that names the current folder",
    way: "tool",
    path: [".", clean].join(delimiter),
    hasShell: true,
    expected: windows ? "programs" : "here",
  },
  {
    name: "the editor, with a PATH that names the current folder",
    way: "editor",
    path: [".", clean].join(delimiter),
    hasShell: true,
    expected: "here",
  },
  {
    name: "a tool, with an empty entry in PATH",
    way: "tool",
    path: ["", clean].join(delimiter),
    hasShell: true,
    expected: windows ? "programs" : "here",
  },
]

for (const [runner, command] of [
  ["with Node", [process.execPath, program]],
  ["natively", [executable]],
] as const) {
  describe(`the program that runs, ${runner}`, () => {
    for (const { name, way, path, hasShell, expected, onlyOn } of cases) {
      const skip = onlyOn !== undefined && (onlyOn === "windows") !== windows
      test(name, { skip }, async () => {
        assert.equal(await search(command, way, environment(path, hasShell)), expected)
      })
    }
  })
}
