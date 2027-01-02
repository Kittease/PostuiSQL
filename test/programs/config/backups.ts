// Makes backups as an engine does, with a program of ours in the place of `pg_dump`, below folders whose
// names have accents. `test/config-native.test.ts` copies the executable of this suite as `dump-tool`,
// with its version in the name of a folder: the first lines below are what it then does.
import { readdirSync, readFileSync, statSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { createWholeFile } from "../../../src/config/backup-file.ts"
import { findTool, runBackupTool, type WantedTool } from "../../../src/config/backup-tool.ts"
import { writeNewFile } from "../../../src/config/disk.ts"
import { isCancelled } from "../../../src/core/errors.ts"

const isTool = /^dump-tool(?:\.exe)?$/.test(basename(process.execPath))
if (isTool) {
  await actAsTool(process.argv.slice(2))
}

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "found: usuels é/18/bin, 18.6",
  "given: programmes é/16/bin has the version 16.6, which is too old for this database. Install 17.",
  "another program: programmes é/16/bin is not the dump-tool that this database needs. Install 17.",
  'args: --mode=write --file=<hidden>/backup base=é %PATH% a"b',
  "variables: PATH TOOL_HOST TOOL_PASSWORD",
  "the same PATH: true",
  "TOOL_HOST: hôte",
  "TOOL_PASSWORD: hunter2 é",
  "where: <hidden>",
  "said: a word about ***",
  "made: shop é.dump, for its owner only: true",
  "again: <folder>/shop é.dump is already there, and a backup never replaces a file.",
  "failed: no login with ***\\x1b[2J\\ndump-tool failed with the code 7.",
  "silent: The backup was not written, and nothing says why.",
  "missing: <tool> could not be started.",
  "cancelled: cancelled, the program is gone",
  "left: shop é.dump",
  "the password is in an argument, a message or an error: false",
]

const password = "hunter2 é"

/** Another program, which makes the backup, or not. */
async function actAsTool(args: readonly string[]): Promise<void> {
  const version = basename(dirname(dirname(process.execPath)))
  const option = (name: string) =>
    args.find((arg) => arg.startsWith(name))?.slice(name.length) ?? ""
  const mode = option("--mode=")
  const file = option("--file=")
  let status = 0
  if (args[0] === "--version") {
    console.log(`dump-tool (Shop) ${version}.6`)
  } else if (mode === "write") {
    const variables = Object.keys(process.env).map((name) => `${name}=${process.env[name] ?? ""}`)
    writeNewFile(file, [process.cwd(), args.join(" "), ...variables].join("\n"), 0o644)
    console.error(`a word about ${process.env.TOOL_PASSWORD}`)
  } else if (mode === "fail") {
    writeNewFile(file, "a part", 0o644)
    console.error(`no login with ${process.env.TOOL_PASSWORD}\x1b[2J`)
    status = 7
  } else if (mode === "wait") {
    writeNewFile(file, String(process.pid), 0o644)
    await new Promise<void>((resolve) => setTimeout(resolve, 600_000))
  }
  process.exit(status)
}

/** What Windows needs, which Node and scriptc add by themselves. */
const ofWindows = [
  "HOMEDRIVE",
  "HOMEPATH",
  "LOGONSERVER",
  "SYSTEMDRIVE",
  "SYSTEMROOT",
  "TEMP",
  "USERDOMAIN",
  "USERNAME",
  "USERPROFILE",
  "WINDIR",
]

/** Whether a variable comes from the system and not from us, with the value that it has here. */
export function isOfSystem(name: string, value: string): boolean {
  if (process.platform === "darwin") {
    // The system gives it to each program that it starts.
    return name === "__CF_USER_TEXT_ENCODING"
  }
  return (
    process.platform === "win32" &&
    ofWindows.includes(name.toUpperCase()) &&
    value === process.env[name]
  )
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export async function run(): Promise<void> {
  const home = dirname(process.cwd())
  const folder = join(home, "sauvegardes é")
  const path = join(folder, "shop é.dump")
  const printed: string[] = []
  /** Prints without what changes from one run or one system to another. */
  const print = (text: string) => {
    const line = text
      .replaceAll(folder, "<folder>")
      .replaceAll(home, "")
      .replaceAll("\\bin\\dump-tool.exe", "/bin")
      .replaceAll("/bin/dump-tool", "/bin")
      .replaceAll("dump-tool.exe", "dump-tool")
      .replaceAll("\r", "")
      .replaceAll("\n", "\\n")
      .replace(/\\(usuels é|programmes é)\\(\d+)/, "/$1/$2")
      .replace(/(: )\//, "$1")
      .replace(/<folder>[\\/]\.shop é\.dump\.[0-9a-f]{12}\.tmp/, "<hidden>")
      .replace("<hidden>\\", "<hidden>/")
      .replace("<folder>\\", "<folder>/")
    printed.push(line)
    console.log(line)
  }
  const failureOf = async (work: Promise<unknown>): Promise<string> => {
    try {
      await work
      return "it did not fail"
    } catch (error) {
      if (isCancelled(error)) {
        return "cancelled"
      }
      return error instanceof Error ? error.message : String(error)
    }
  }

  const wanted = (pattern: RegExp): WantedTool => ({
    name: "dump-tool",
    folders: [join(home, "nowhere", "*", "bin"), join(home, "usuels é", "*", "bin")],
    readVersion: (text) => pattern.exec(text)?.[1] ?? null,
    isRecent: (version) => Number.parseInt(version, 10) >= 17,
    advice: "Install 17.",
  })
  const shop = wanted(/^dump-tool \(Shop\) ([\d.]+)$/)
  const tool = await findTool(shop, null)
  print(`found: ${dirname(tool.path)}, ${tool.version}`.replaceAll("\\bin,", "/bin,"))
  print(`given: ${await failureOf(findTool(shop, "dump-tool"))}`)
  print(`another program: ${await failureOf(findTool(wanted(/^other ([\d.]+)$/), null))}`)

  /** What an engine does: the program writes the file that it is given. */
  const make = (mode: string, program: string, signal?: AbortSignal) => async (file: string) => {
    const said = await runBackupTool({
      program,
      args: [`--mode=${mode}`, `--file=${file}`, "base=é", "%PATH%", 'a"b'],
      variables: { TOOL_HOST: "hôte" },
      password: { variable: "TOOL_PASSWORD", value: password },
      folder: dirname(file),
      signal,
    })
    print(`said: ${said}`)
  }

  await createWholeFile(path, make("write", tool.path))
  const [where = "", args = "", ...variables] = readFileSync(path, "utf8").split("\n")
  print(`where: ${where}`)
  // Before `print`, which looks for the password.
  const pairs = variables.map((line): [string, string] => {
    const end = line.indexOf("=")
    return [line.slice(0, end), line.slice(end + 1)]
  })
  const ours = pairs.filter(([name, value]) => !isOfSystem(name, value))
  print(`args: ${args}`)
  print(
    `variables: ${ours
      .map(([name]) => name)
      .sort()
      .join(" ")}`,
  )
  for (const [name, value] of ours) {
    if (name === "PATH") {
      print(`the same PATH: ${value === process.env.PATH}`)
    } else {
      console.log(`${name}: ${value}`)
    }
  }
  const mode = statSync(path).mode & 0o777
  const isPrivate = process.platform === "win32" || mode === 0o600
  print(`made: ${basename(path)}, for its owner only: ${isPrivate}`)

  print(`again: ${await failureOf(createWholeFile(path, make("write", tool.path)))}`)
  const other = join(folder, "other.dump")
  print(`failed: ${await failureOf(createWholeFile(other, make("fail", tool.path)))}`)
  print(`silent: ${await failureOf(createWholeFile(other, make("nothing", tool.path)))}`)
  const missing = join(home, "no-such-tool")
  const notFound = await failureOf(createWholeFile(other, make("write", missing)))
  print(`missing: ${notFound.replace(missing, "<tool>")}`)

  const controller = new AbortController()
  let pid = 0
  const cancelled = await failureOf(
    createWholeFile(
      other,
      async (file) => {
        const watcher = setInterval(() => {
          const text = statSync(file, { throwIfNoEntry: false }) ? readFileSync(file, "utf8") : ""
          if (text !== "") {
            pid = Number(text)
            controller.abort()
          }
        }, 20)
        try {
          await make("wait", tool.path, controller.signal)(file)
        } finally {
          clearInterval(watcher)
        }
      },
      { signal: controller.signal },
    ),
  )
  // Natively, Windows still knows the program for a moment.
  while (isRunning(pid)) {
    await new Promise<void>((resolve) => setTimeout(resolve, 20))
  }
  print(`cancelled: ${cancelled}, the program is gone`)
  print(`left: ${readdirSync(folder).join(", ")}`)
  const isShown = printed.some((line) => line.includes("hunter2"))
  print(`the password is in an argument, a message or an error: ${isShown}`)
}
