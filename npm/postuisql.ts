#!/usr/bin/env node
// The command of the npm package. It runs the executable of this system when npm has installed the
// package that holds it, and the sources otherwise. In the npm package this file and the sources
// are JavaScript, because Node refuses to run TypeScript under node_modules.
import { spawn } from "node:child_process"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"

const windows = process.platform === "win32"
const args = process.argv.slice(2)

/** The path of the executable of this system, or null when its package is not installed. */
function findExecutable(): string | null {
  const name = `@postuisql/${process.platform}-${process.arch}`
  try {
    const manifest = createRequire(import.meta.url).resolve(`${name}/package.json`)
    return join(dirname(manifest), windows ? "postuisql.exe" : "postuisql")
  } catch {
    return null
  }
}

const executable = findExecutable()
if (executable !== null && windows) {
  const child = spawn(executable, args, { stdio: "inherit" })
  // Ctrl+C reaches the executable too, and it is the one that decides whether to stop.
  process.on("SIGINT", () => {})
  child.on("exit", (code) => {
    process.exitCode = code ?? 1
  })
  child.on("error", (error) => {
    console.error(`Could not start ${executable}: ${error.message}. Install @postuisql/cli again.`)
    process.exitCode = 1
  })
} else if (executable !== null && process.execve !== undefined) {
  // Takes the place of this process, so that signals, Ctrl+Z and the exit code need no relay.
  process.execve(executable, [executable, ...args])
} else if (Number.parseInt(process.versions.node, 10) >= 24) {
  await import("../src/main.ts")
} else {
  console.error(
    `PostuiSQL needs Node 24 or later on this system, and this is Node ${process.versions.node}. Install a newer Node, or download an executable from https://github.com/Kittease/PostuiSQL/releases`,
  )
  process.exitCode = 1
}
