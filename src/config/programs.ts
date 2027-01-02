// Starts other programs. The rest of `src/` must use these functions for that: the linter refuses those
// of `node:child_process`.
//
// Windows looks for a program that is given by its name in the current folder before `PATH`, and so do
// Node, scriptc and `cmd.exe`. PostuiSQL is started inside repositories, and a cloned one can hold an
// `ssh.exe` or a `notepad.exe`. So on Windows, this module looks for the program itself.
// biome-ignore lint/style/noRestrictedImports: this module is the one that starts programs.
import type { ChildProcessWithoutNullStreams } from "node:child_process"
// biome-ignore lint/style/noRestrictedImports: the same. The comment is only for the line below it.
import { type ChildProcess, spawn, spawnSync } from "node:child_process"
import { statSync } from "node:fs"

/** Where programs are looked for. Tests inject it to act as another system. */
export interface ProgramPlaces {
  readonly platform: NodeJS.Platform
  /** The value of `PATH`. */
  readonly path: string | undefined
  /** The value of `%SystemRoot%`. */
  readonly systemRoot: string | undefined
  readonly isFile: (path: string) => boolean
}

function systemPlaces(): ProgramPlaces {
  return {
    platform: process.platform,
    path: process.env.PATH,
    systemRoot: process.env.SystemRoot,
    isFile: (path) => {
      try {
        return statSync(path).isFile()
      } catch {
        return false
      }
    },
  }
}

/**
 * Whether a path of Windows leads to the same place from every folder: it starts with a drive and a
 * separator, or with the name of a server. `\tools` does not, since it is on the current drive.
 */
function isFixed(path: string): boolean {
  return /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/])/.test(path)
}

/**
 * The path of a program that comes with Windows, from the folder `System32`.
 *
 * @param systemRoot the value of `%SystemRoot%`, if any.
 */
export function systemProgram(name: string, systemRoot: string | undefined): string {
  const root = systemRoot !== undefined && isFixed(systemRoot) ? systemRoot : "C:\\Windows"
  return `${root}\\System32\\${name}`
}

/**
 * What to start for the name of a program. On Windows, it is the path of the one that a folder of
 * `PATH` holds, never one of the current folder, nor of an entry of `PATH` that depends on it. When
 * there is none, the path leads to no file, so that the start fails as for any missing program. A path
 * is left as it is, and so is a name on other systems, which only look in `PATH`.
 */
export function findProgram(name: string, places: ProgramPlaces = systemPlaces()): string {
  const { platform, path = "", systemRoot, isFile } = places
  if (platform !== "win32" || /[\\/:]/.test(name)) {
    return name
  }
  for (const entry of path.split(";")) {
    const found = programOfWindows(entry, name, isFile)
    if (found !== null) {
      return found
    }
  }
  return systemProgram(name.includes(".") ? name : `${name}.exe`, systemRoot)
}

/** The program of a folder of Windows, or null when there is none or when the current folder decides. */
function programOfWindows(
  entry: string,
  name: string,
  isFile: (path: string) => boolean,
): string | null {
  const folder = entry.trim().replace(/^"(.*)"$/, "$1")
  if (!isFixed(folder)) {
    return null
  }
  // Those that Windows starts without a shell. A name that has an extension is also tried as it is.
  const names = [...(name.includes(".") ? [name] : []), `${name}.com`, `${name}.exe`]
  for (const file of names) {
    const found = `${folder.replace(/[\\/]+$/, "")}\\${file}`
    if (isFile(found)) {
      return found
    }
  }
  return null
}

/**
 * The whole paths of every program that has a name: those of `PATH`, then those of other folders, in
 * their order. On every system, a folder that depends on the current one is passed over.
 *
 * @param name without a separator.
 */
export function findPrograms(
  name: string,
  folders: readonly string[],
  places: ProgramPlaces = systemPlaces(),
): readonly string[] {
  const { platform, path = "", isFile } = places
  const isWindows = platform === "win32"
  const found: string[] = []
  for (const folder of [...path.split(isWindows ? ";" : ":"), ...folders]) {
    let program: string | null = null
    if (isWindows) {
      program = programOfWindows(folder, name, isFile)
    } else if (folder.startsWith("/")) {
      const file = `${folder.replace(/\/+$/, "")}/${name}`
      program = isFile(file) ? file : null
    }
    if (program !== null && !found.includes(program)) {
      found.push(program)
    }
  }
  return found
}

/**
 * Tells Windows not to look in the current folder when this process, or one that it starts, gives the
 * name of a program. `cmd.exe` follows it for the commands of the user, and `ssh` starts others too.
 * Other systems ignore it.
 */
function forgetCurrentFolder(): void {
  if (process.platform === "win32") {
    process.env.NoDefaultCurrentDirectoryInExePath = "1"
  }
}

/** Starts a program without a shell, with a pipe for its input and for each of its outputs. */
export function startTool(command: string, args: string[]): ChildProcessWithoutNullStreams {
  forgetCurrentFolder()
  return spawn(findProgram(command), args, {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  })
}

/** What a program that was waited for has written. */
export interface ProgramOutput {
  /** Null when it could not be started, or was stopped. */
  readonly status: number | null
  readonly text: string
  /** Whether it was stopped because it did not end in time. */
  readonly late: boolean
}

/** The longest output that is read, in bytes: far more than a person copies. */
const maxOutput = 100_000_000

/**
 * Runs a program without a shell and without an input, and waits until it ends. Nothing else runs in
 * between: only for a program that answers at once, when what comes next needs its answer.
 */
export function readProgram(command: string, args: string[], timeout: number): ProgramOutput {
  forgetCurrentFolder()
  // scriptc 0.6.0 cannot take the properties of this result apart.
  const ended = spawnSync(findProgram(command), args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout,
    maxBuffer: maxOutput,
    windowsHide: true,
  })
  if (ended.error !== undefined) {
    return { status: null, text: "", late: ended.error.message.includes("ETIMEDOUT") }
  }
  return { status: ended.status, text: ended.stdout, late: false }
}

/**
 * Starts a program without a shell, of which only what it writes on its standard error is read.
 *
 * @param input `inherit` for one that can ask something in the terminal. Any other has no window.
 */
export function startListened(
  command: string,
  args: string[],
  input: "pipe" | "ignore" | "inherit",
): ChildProcess {
  forgetCurrentFolder()
  const program = findProgram(command)
  if (input === "pipe") {
    return spawn(program, args, { stdio: ["pipe", "ignore", "pipe"], windowsHide: true })
  }
  const asks = input === "inherit"
  return spawn(program, args, {
    stdio: [asks ? "inherit" : "ignore", "ignore", "pipe"],
    windowsHide: !asks,
  })
}

/**
 * Starts a program without a shell, in a folder, with these variables and none of ours. What it writes
 * is read, and it has no input. On Windows, Node and scriptc add what the system itself needs, such as
 * `SystemRoot` and `TEMP`.
 *
 * @param program a whole path.
 */
export function startApart(
  program: string,
  args: string[],
  variables: Record<string, string>,
  folder: string,
): ChildProcess {
  return spawn(program, args, {
    cwd: folder,
    env: variables,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  })
}

/**
 * Runs a command line of the user in the terminal, through the shell, with the path of a file after its
 * own arguments. The shell finds its programs in `PATH`, as the user wrote it.
 */
export function startCommandLine(line: string, file: string): ChildProcess {
  forgetCurrentFolder()
  if (process.platform === "win32") {
    // Windows always sets it. Without it, Node would look for `cmd.exe` by its name.
    if (!isFixed(process.env.ComSpec ?? "")) {
      process.env.ComSpec = systemProgram("cmd.exe", process.env.SystemRoot)
    }
    return spawn(`${line} "${file}"`, { shell: true, stdio: "inherit" })
  }
  return spawn("/bin/sh", ["-c", `${line} "$1"`, "sh", file], { stdio: "inherit" })
}
