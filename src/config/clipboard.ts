// The clipboard of the system, reached through the tool of each system, or through the terminal.
//
// The text only travels on standard input and output: process arguments are visible to every user of
// the machine and limited in size. It is never copied into an error.
import type { Clipboard } from "../core/index.ts"
import { powershell } from "./powershell.ts"
import { type ProgramOutput, readProgram } from "./programs.ts"
import { runTool, ToolError, type ToolRunner } from "./run-tool.ts"

/** What the clipboard depends on. */
export interface ClipboardOptions {
  platform: NodeJS.Platform
  env: Record<string, string | undefined>
  /** Writes an escape sequence to the terminal, or null when there is no terminal. */
  terminal: ((sequence: string) => void) | null
  /** Tests replace it to see what is run. */
  run?: ToolRunner
  /** The same for the programs that read. */
  readWith?: (command: string, args: string[]) => ProgramOutput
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

/** The same for a program that reads. Nothing answers the user meanwhile, so it is shorter. */
const readTimeout = 5000

const defaultReader = (command: string, args: string[]): ProgramOutput =>
  readProgram(command, args, readTimeout)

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

/** A program that writes what the clipboard holds. */
interface PasteTool {
  readonly name: string
  readonly command: string
  readonly args: string[]
  /** Whether it writes the base64 of the text. */
  readonly base64: boolean
  /** What to do when it gives no text, as a sentence. */
  readonly advice: string
}

/** Writes the text in base64, as the other script reads it. It is empty when there is none. */
export const windowsPasteScript = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
Add-Type -AssemblyName System.Windows.Forms
$text = [Windows.Forms.Clipboard]::GetText('UnicodeText')
[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text)))
exit 0
} catch { exit 1 }
`

/** A tool of Linux, which also fails when the clipboard holds no text. */
function linuxPasteTool(name: string, args: string[], variable: string): PasteTool {
  const advice = `Copy a text first, and check that ${variable} names your screen.`
  return { name, command: name, args, base64: false, advice }
}

/** The tools that can read the clipboard here, the best first. */
function pasteToolsOf({
  platform,
  env,
}: Pick<ClipboardOptions, "platform" | "env">): readonly PasteTool[] {
  if (platform === "darwin") {
    const args = ["LC_ALL=en_US.UTF-8", "/usr/bin/pbpaste"]
    const advice = "Try again."
    return [{ name: "pbpaste", command: "/usr/bin/env", args, base64: false, advice }]
  }
  if (platform === "win32") {
    const { command, args } = powershell(windowsPasteScript, env.SystemRoot)
    const advice = "Another program may be using the clipboard: try again."
    return [{ name: "PowerShell", command, args, base64: true, advice }]
  }
  const tools: PasteTool[] = []
  if (isSet(env.WAYLAND_DISPLAY)) {
    const args = ["--no-newline", "--type", "text/plain"]
    tools.push(linuxPasteTool("wl-paste", args, "WAYLAND_DISPLAY"))
  }
  if (isSet(env.DISPLAY)) {
    tools.push(linuxPasteTool("xclip", ["-selection", "clipboard", "-o"], "DISPLAY"))
    tools.push(linuxPasteTool("xsel", ["--clipboard", "--output"], "DISPLAY"))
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
  const { platform, env, terminal, run = defaultRunner, readWith = defaultReader } = options
  const remote = isSet(env.SSH_TTY) || isSet(env.SSH_CONNECTION)
  /**
   * The last text written, unless the clipboard of this computer has it: it is not there yet, could
   * not be copied, or went to the terminal, which gives nothing back.
   */
  let kept: string | null = null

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

  /** Returns whether the clipboard of this computer has the text. */
  async function copy(text: string): Promise<boolean> {
    if (remote) {
      // The tools of this computer would copy to a clipboard the user is not in front of.
      const missing = "Through SSH, only a terminal can copy. Run PostuiSQL in one."
      copyThroughTerminal(text, missing, "Copy a smaller part.")
      return false
    }
    for (const tool of toolsOf({ platform, env })) {
      if (await copyWith(run, tool, text)) {
        return true
      }
    }
    const advice = missingAdvice(platform)
    copyThroughTerminal(text, `No clipboard tool was found. ${advice}`, advice)
    return false
  }

  function read(): string {
    if (kept !== null) {
      return kept
    }
    const advice = "Paste with the keys of your terminal, in insert mode."
    if (remote) {
      throw new Error(`Through SSH, only what was copied in PostuiSQL can be read. ${advice}`)
    }
    for (const tool of pasteToolsOf({ platform, env })) {
      const { status, text, late } = readWith(tool.command, tool.args)
      if (late) {
        throw new Error(`${tool.name} did not answer in time. ${tool.advice}`)
      }
      if (status === 0) {
        return tool.base64 ? Buffer.from(text, "base64").toString("utf8") : text
      }
      if (status !== null && status !== notFound) {
        throw new Error(`${tool.name} gave no text. ${tool.advice}`)
      }
    }
    throw new Error(`No tool can read it. ${advice}`)
  }

  // One text at a time, or the last one copied might not be the one that stays.
  let previous: Promise<void> = Promise.resolve()
  let last = 0

  return {
    write: (text) => {
      last++
      kept = text
      const number = last
      const written = previous.then(async () => {
        // A newer text would replace this one at once, as when `x` is held down in the editor.
        if (number === last && (await copy(text)) && number === last) {
          kept = null
        }
      })
      previous = written.catch(() => {})
      return written
    },
    read,
  }
}
