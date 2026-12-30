// The clipboard of the system, reached through the tool of each system, or through the terminal.
//
// The text only travels on standard input: process arguments are visible to every user of the
// machine and limited in size. It is never copied into an error.
import type { Clipboard } from "../core/index.ts"
import { powershell } from "./powershell.ts"
import { runTool, ToolError, type ToolRunner } from "./run-tool.ts"

/** What the clipboard depends on. */
export interface ClipboardOptions {
  platform: NodeJS.Platform
  env: Record<string, string | undefined>
  /** Writes an escape sequence to the terminal, or null when there is no terminal. */
  terminal: ((sequence: string) => void) | null
  /** Tests replace it to see what is run. */
  run?: ToolRunner
}

/** A program that copies what it reads. */
interface CopyTool {
  readonly name: string
  readonly command: string
  readonly args: string[]
  /** Whether it reads the base64 of the text. */
  readonly base64: boolean
  /** What to do when it fails, as a sentence. */
  readonly advice: string
}

/** Long enough for PowerShell to start on a busy computer. */
const toolTimeout = 20_000

const defaultRunner: ToolRunner = (command, args, input) =>
  runTool(command, args, input, toolTimeout)

/** The status of a program that was not found by `env` or by a shell. */
const notFound = 127

/**
 * The longest base64 sent to a terminal. Terminals drop a longer sequence without a word, each at
 * a size of its own.
 */
export const terminalLimit = 74_994

/**
 * Copies text that comes in base64, so that the encoding of the console does not matter. `SetText`
 * refuses empty text, hence `Clear`.
 */
export const windowsCopyScript = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
Add-Type -AssemblyName System.Windows.Forms
$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())
$text = [Text.Encoding]::UTF8.GetString($bytes)
if ($text.Length -eq 0) { [Windows.Forms.Clipboard]::Clear() }
else { [Windows.Forms.Clipboard]::SetText($text, 'UnicodeText') }
exit 0
} catch { exit 1 }
`

/** `pbcopy` reads UTF-8 only in a UTF-8 locale. This one is on every Mac. */
const macTool: CopyTool = {
  name: "pbcopy",
  command: "/usr/bin/env",
  args: ["LC_ALL=en_US.UTF-8", "/usr/bin/pbcopy"],
  base64: false,
  advice: "Try again.",
}

/**
 * A tool of Linux. It leaves a process behind that holds the clipboard, and its output with it: the
 * shell sends that output nowhere, or the end of the tool would never be seen.
 */
function linuxTool(name: string, args: string[], variable: string): CopyTool {
  return {
    name,
    command: "/bin/sh",
    args: ["-c", 'exec "$0" "$@" >/dev/null 2>&1', name, ...args],
    base64: false,
    advice: `Check that ${variable} names your screen.`,
  }
}

function isSet(value: string | undefined): boolean {
  return value !== undefined && value !== ""
}

/** The tools that can work here, the best first. */
function toolsOf({ platform, env }: Pick<ClipboardOptions, "platform" | "env">): CopyTool[] {
  if (platform === "darwin") {
    return [macTool]
  }
  if (platform === "win32") {
    const { command, args } = powershell(windowsCopyScript, env.SystemRoot)
    const advice = "Another program may be using the clipboard: try again."
    return [{ name: "PowerShell", command, args, base64: true, advice }]
  }
  const tools: CopyTool[] = []
  if (isSet(env.WAYLAND_DISPLAY)) {
    // Without a type, wl-copy guesses one from the text, and other programs may not paste it.
    tools.push(linuxTool("wl-copy", ["--type", "text/plain"], "WAYLAND_DISPLAY"))
  }
  if (isSet(env.DISPLAY)) {
    tools.push(linuxTool("xclip", ["-selection", "clipboard"], "DISPLAY"))
    tools.push(linuxTool("xsel", ["--clipboard", "--input"], "DISPLAY"))
  }
  return tools
}

/** What to do when no tool was found, as a sentence. */
function missingAdvice(platform: NodeJS.Platform): string {
  switch (platform) {
    case "darwin":
      return "Check that /usr/bin/pbcopy exists."
    case "win32":
      return "Check that Windows PowerShell is installed."
    default:
      return "Install wl-clipboard on Wayland, or xclip or xsel on X11."
  }
}

/** Runs a tool. Returns false when it is not installed, and throws when it fails. */
async function copyWith(run: ToolRunner, tool: CopyTool, text: string): Promise<boolean> {
  const { name, command, args, base64, advice } = tool
  const input = base64 ? Buffer.from(text, "utf8").toString("base64") : text
  let status: number | null
  try {
    status = (await run(command, args, input)).status
  } catch (error) {
    if (!(error instanceof ToolError)) {
      throw error
    }
    if (error.failure === "timeout") {
      throw new Error(`${name} did not answer in time. ${advice}`)
    }
    return false
  }
  if (status === notFound) {
    return false
  }
  if (status !== 0) {
    const end = status === null ? "was stopped" : `failed (code ${status})`
    throw new Error(`${name} ${end}. ${advice}`)
  }
  return true
}

/**
 * The OSC 52 sequence, which asks the terminal to copy a text. It works through SSH, since the
 * terminal is on the computer of the user.
 *
 * @param inTmux wraps it so that tmux gives it to its own terminal.
 */
function copySequence(encoded: string, inTmux: boolean): string {
  const sequence = `\x1b]52;c;${encoded}\x07`
  return inTmux ? `\x1bPtmux;${sequence.replaceAll("\x1b", "\x1b\x1b")}\x1b\\` : sequence
}

/** Creates the clipboard of the system. Nothing is run until a text is written. */
export function createClipboard(options: ClipboardOptions): Clipboard {
  const { platform, env, terminal, run = defaultRunner } = options
  const remote = isSet(env.SSH_TTY) || isSet(env.SSH_CONNECTION)

  /**
   * @param missing why there is no other way, for when there is no terminal either.
   * @param advice what to do about a text that is too long, as a sentence.
   */
  function copyThroughTerminal(text: string, missing: string, advice: string): void {
    if (terminal === null) {
      throw new Error(missing)
    }
    const encoded = Buffer.from(text, "utf8").toString("base64")
    if (encoded.length > terminalLimit) {
      throw new Error(`The text is too long to copy through the terminal. ${advice}`)
    }
    terminal(copySequence(encoded, isSet(env.TMUX)))
  }

  async function copy(text: string): Promise<void> {
    if (remote) {
      // The tools of this computer would copy to a clipboard the user is not in front of.
      const missing = "Through SSH, only a terminal can copy. Run PostuiSQL in one."
      copyThroughTerminal(text, missing, "Copy a smaller part.")
      return
    }
    for (const tool of toolsOf({ platform, env })) {
      if (await copyWith(run, tool, text)) {
        return
      }
    }
    const advice = missingAdvice(platform)
    copyThroughTerminal(text, `No clipboard tool was found. ${advice}`, advice)
  }

  // One text at a time, or the last one copied might not be the one that stays.
  let previous: Promise<void> = Promise.resolve()
  let last = 0

  return {
    write: (text) => {
      last++
      const number = last
      const written = previous.then(async () => {
        // A newer text would replace this one at once, as when `x` is held down in the editor.
        if (number === last) {
          await copy(text)
        }
      })
      previous = written.catch(() => {})
      return written
    },
  }
}
