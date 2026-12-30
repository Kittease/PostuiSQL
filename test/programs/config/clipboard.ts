// Copies a text on every system, with programs that only say how they were called.
import { createClipboard, terminalLimit } from "../../../src/config/clipboard.ts"

const text = "Zoë\t🐘 漢\r\nlast\n"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  'darwin /usr/bin/env "Zoë\\t🐘 漢\\r\\nlast\\n"',
  "win32 C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
  'linux "\\u001b]52;c;Wm/D',
  'linux "\\u001bPtmux;\\u001b\\u001b]52;c;Wm/D',
  "too long to copy through the terminal",
  "wl-copy failed (code 1)",
]

async function copy(
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
  status: number,
  copied: string = text,
): Promise<void> {
  const clipboard = createClipboard({
    platform,
    env,
    terminal: (sequence) => console.log(platform, JSON.stringify(sequence)),
    run: async (command, args, input) => {
      console.log(platform, command, JSON.stringify(input), args.join(" "))
      return { status, stdout: "", stderr: "" }
    },
  })
  try {
    await clipboard.write(copied)
  } catch (error) {
    console.log(platform, error instanceof Error && error.message)
  }
}

export async function run(): Promise<void> {
  const wayland = { WAYLAND_DISPLAY: "wayland-0", DISPLAY: ":0" }
  await copy("darwin", {}, 0)
  await copy("win32", {}, 0)
  await copy("linux", wayland, 0)
  await copy("linux", wayland, 1)
  await copy("linux", wayland, 127)
  await copy("linux", { SSH_TTY: "/dev/pts/0" }, 0)
  await copy("linux", { SSH_CONNECTION: "a b", TMUX: "/tmp/tmux" }, 0)
  await copy("linux", {}, 0, "x".repeat(terminalLimit))
}
