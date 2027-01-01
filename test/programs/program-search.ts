// Starts a program in one of the ways of the app, and prints the folder of the one that ran. Without
// `search`, it is the program that is found: it prints the folder it is in, and ends.
// `test/program-search.test.ts` puts copies of it in several folders, under the names that are started.
import { fork } from "node:child_process"
import { readFileSync } from "node:fs"
import { basename, dirname } from "node:path"
import { writeNewFile } from "../../src/config/disk.ts"
import { createExternalEditor } from "../../src/config/external-editor.ts"
import { powershell } from "../../src/config/powershell.ts"
import { runTool } from "../../src/config/run-tool.ts"
import { openTunnel } from "../../src/ssh/tunnel.ts"
import "../helpers/whole-runtime.ts"

/** Starts a program by its name, without a shell. */
async function startTool(): Promise<void> {
  console.log((await runTool("postuisql-tool", [], "")).stdout.trim())
}

/** Starts the program that the clipboard and the keychain of Windows use. */
async function startPowerShell(): Promise<void> {
  const { command, args } = powershell("[Console]::Out.Write('system')", process.env.SystemRoot)
  console.log((await runTool(command, args, "")).stdout.trim())
}

/** Starts an editor, which prints by itself: it has the terminal. */
async function startEditor(editor: string | undefined): Promise<void> {
  const env = { EDITOR: editor }
  const external = createExternalEditor({ platform: process.platform, env })
  const edited = await external.edit("select 1", null)
  if (!edited.saved) {
    console.log(edited.reason)
  }
}

/** Starts this program again, as the client of SQLite does. */
async function startItself(): Promise<void> {
  const child = fork(new URL("./program-search-child.ts", import.meta.url), [process.execPath], {
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  })
  const waker = setInterval(() => {}, 50)
  await new Promise<void>((resolve) => {
    child.on("exit", () => resolve())
    child.on("error", () => resolve())
  })
  clearInterval(waker)
}

/** Where the program that runs in place of `ssh` writes its folder: nobody reads its output. */
const sshTrace = "ssh.txt"

/** Opens a tunnel, which fails: what runs is not `ssh`. */
async function startSsh(): Promise<void> {
  const server = { user: null, host: "bastion", port: null }
  const target = { server, host: "db.internal", port: 5432 }
  try {
    await openTunnel(target, false, new AbortController().signal)
    console.log("the tunnel is open")
  } catch {
    console.log(readFileSync(sshTrace, "utf8"))
  }
}

const [, , mode, way] = process.argv
if (mode !== "search") {
  const folder = basename(dirname(process.execPath))
  console.log(folder)
  if (process.argv.includes("-L")) {
    writeNewFile(sshTrace, folder, 0o600)
  }
} else if (way === "ssh") {
  await startSsh()
} else if (way === "tool") {
  await startTool()
} else if (way === "powershell") {
  await startPowerShell()
} else if (way === "editor") {
  await startEditor("postuisql-tool")
} else if (way === "default editor") {
  await startEditor(undefined)
} else if (way === "itself") {
  await startItself()
}
