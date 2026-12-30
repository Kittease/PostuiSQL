// Reads the real clipboard of this computer, and puts back what a test replaced.
import { powershell } from "../../src/config/powershell.ts"
import { runTool } from "../../src/config/run-tool.ts"

/** The clipboard of this computer, for a test that uses the real one. */
export interface SystemClipboard {
  /** The text it holds. Rejects when it holds none. */
  read: () => Promise<string>
  /** Remembers what it holds. The function it gives puts it back. */
  save: () => Promise<() => Promise<void>>
}

async function output(command: string, args: string[], input = ""): Promise<string> {
  const { status, stdout } = await runTool(command, args, input, 30_000)
  if (status !== 0) {
    // Without what it printed, which could be what the user had copied.
    throw new Error(`${command} ended with code ${status}.`)
  }
  return stdout
}

/** Every item in every format it has, such as an image or styled text, as JSON. */
const macSave = `ObjC.import("AppKit")
const items = ObjC.unwrap($.NSPasteboard.generalPasteboard.pasteboardItems) || []
JSON.stringify(items.map((item) => ObjC.deepUnwrap(item.types).map((type) => {
  const data = item.dataForType(type)
  return [type, data.isNil() ? null : ObjC.unwrap(data.base64EncodedStringWithOptions(0))]
})))`

const macRestore = `ObjC.import("AppKit")
const input = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
const text = $.NSString.alloc.initWithDataEncoding(input, $.NSUTF8StringEncoding)
const board = $.NSPasteboard.generalPasteboard
board.clearContents
board.writeObjects($(JSON.parse(ObjC.unwrap(text)).map((types) => {
  const item = $.NSPasteboardItem.alloc.init
  for (const [type, data] of types) {
    if (data !== null) {
      item.setDataForType($.NSData.alloc.initWithBase64EncodedStringOptions(data, 0), type)
    }
  }
  return item
})))
undefined`

const mac: SystemClipboard = {
  read: () => output("/usr/bin/env", ["LC_ALL=en_US.UTF-8", "/usr/bin/pbpaste"]),
  save: async () => {
    const script = ["-l", "JavaScript", "-e"]
    const saved = (await output("/usr/bin/osascript", [...script, macSave])).trim()
    return async () => {
      await output("/usr/bin/osascript", [...script, macRestore], saved)
    }
  },
}

/** A clipboard of which only the text can be put back. */
function ofText(
  read: () => Promise<string>,
  write: (text: string) => Promise<unknown>,
): SystemClipboard {
  return {
    read,
    save: async () => {
      const saved = await read().catch(() => null)
      return async () => {
        if (saved !== null) {
          await write(saved)
        }
      }
    },
  }
}

function runScript(script: string, input: string): Promise<string> {
  const { command, args } = powershell(
    `Add-Type -AssemblyName System.Windows.Forms\n${script}`,
    process.env.SystemRoot,
  )
  return output(command, args, input)
}

const windows = ofText(
  async () => {
    const script = `$text = [Windows.Forms.Clipboard]::GetText('UnicodeText')
[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text)))`
    return Buffer.from(await runScript(script, ""), "base64").toString("utf8")
  },
  (text) =>
    runScript(
      `$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())
if ($bytes.Length -gt 0) { [Windows.Forms.Clipboard]::SetText([Text.Encoding]::UTF8.GetString($bytes)) }`,
      Buffer.from(text, "utf8").toString("base64"),
    ),
)

/** The commands that read and write the clipboard of a Linux desktop, the preferred ones first. */
function linuxTools(): { read: string; write: string }[] {
  const x11 = [
    { read: "xclip -selection clipboard -o", write: "xclip -selection clipboard" },
    { read: "xsel --clipboard --output", write: "xsel --clipboard --input" },
  ]
  return [
    ...(process.env.WAYLAND_DISPLAY
      ? [{ read: "wl-paste --no-newline", write: "wl-copy --type text/plain" }]
      : []),
    ...(process.env.DISPLAY ? x11 : []),
  ]
}

/** Returns the clipboard of this computer, or why there is none that a test can use. */
export async function systemClipboard(): Promise<SystemClipboard | string> {
  if (process.platform === "darwin") {
    return mac
  }
  if (process.platform === "win32") {
    return windows
  }
  for (const { read, write } of linuxTools()) {
    const [program = ""] = read.split(" ")
    const found = await runTool("/bin/sh", ["-c", `command -v ${program}`], "")
    if (found.status === 0) {
      return ofText(
        () => output("/bin/sh", ["-c", `exec ${read}`]),
        (text) => output("/bin/sh", ["-c", `exec ${write} >/dev/null 2>&1`], text),
      )
    }
  }
  return "no clipboard tool, or no screen"
}
