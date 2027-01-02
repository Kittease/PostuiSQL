// Reads the clipboard on every system, with programs that only say how they were called. Then runs
// programs of this system and waits for what they write.
import { createClipboard } from "../../../src/config/clipboard.ts"
import { type ProgramOutput, readProgram, systemProgram } from "../../../src/config/programs.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  'reads "Zoë" env LC_ALL=en_US.UTF-8 /usr/bin/pbpaste',
  'reads "Zoë" powershell.exe',
  'reads "Zoë" wl-paste --no-newline --type text/plain',
  "wl-paste gave no text. Copy a text first",
  "No tool can read it.",
  "Through SSH, only what was copied in PostuiSQL can be read.",
  'copied here "Zoë\\t🐘 漢\\r\\nlast\\n"',
  'echo 0 "text" false',
  'fails 3 "text" false',
  'missing null "" false',
  'slow null "" true',
]

/** Reads the clipboard with a program that ends with this status. */
function read(
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
  status: number | null,
): void {
  let tool = ""
  const clipboard = createClipboard({
    platform,
    env,
    terminal: null,
    readWith: (command, args) => {
      const isWindows = platform === "win32"
      const name = command.slice(Math.max(command.lastIndexOf("/"), command.lastIndexOf("\\")) + 1)
      tool = isWindows ? name : `${name} ${args.join(" ")}`
      return { status, text: isWindows ? "Wm/Dqw==" : "Zoë", late: false }
    },
  })
  try {
    // Read first: it says which tool was used.
    const text = clipboard.read()
    console.log("reads", JSON.stringify(text), tool)
  } catch (error) {
    console.log(error instanceof Error && error.message)
  }
}

/** Runs programs that come with this system. */
function readPrograms(): void {
  const show = (name: string, { status, text, late }: ProgramOutput) =>
    console.log(name, status, JSON.stringify(text.trim()), late)
  const isWindows = process.platform === "win32"
  const shell = isWindows ? systemProgram("cmd.exe", process.env.SystemRoot) : "/bin/sh"
  const ends = (status: number) => `echo text${isWindows ? "&" : ";"} exit ${status}`
  const option = isWindows ? "/c" : "-c"
  show("echo", readProgram(shell, [option, ends(0)], 60_000))
  show("fails", readProgram(shell, [option, ends(3)], 60_000))
  show("missing", readProgram("postuisql-no-such-program", [], 60_000))
  const slow = isWindows ? systemProgram("ping.exe", process.env.SystemRoot) : "/bin/sleep"
  show("slow", readProgram(slow, isWindows ? ["-n", "60", "127.0.0.1"] : ["60"], 500))
}

export async function run(): Promise<void> {
  const wayland = { WAYLAND_DISPLAY: "wayland-0", DISPLAY: ":0" }
  read("darwin", {}, 0)
  read("win32", {}, 0)
  read("linux", wayland, 0)
  read("linux", wayland, 1)
  read("linux", wayland, 127)
  read("linux", { SSH_TTY: "/dev/pts/0" }, 0)
  const remote = createClipboard({
    platform: "linux",
    env: { SSH_TTY: "/dev/pts/0" },
    terminal: () => {},
  })
  await remote.write("Zoë\t🐘 漢\r\nlast\n")
  console.log("copied here", JSON.stringify(remote.read()))
  readPrograms()
}
