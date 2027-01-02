import assert from "node:assert/strict"
import { describe, test } from "node:test"
import {
  type ClipboardOptions,
  createClipboard,
  terminalLimit,
  windowsCopyScript,
  windowsPasteScript,
} from "./clipboard.ts"
import type { ProgramOutput } from "./programs.ts"
import { ToolError, type ToolResult } from "./run-tool.ts"

const sample = "Zoë\t🐘 漢\r\n\n$(x) \"q\" 'q'\n"
const x11 = { DISPLAY: ":0" }
const wayland = { WAYLAND_DISPLAY: "wayland-0", DISPLAY: ":0" }

/** What the program at the end of a command line is: Linux tools are started by a shell. */
function toolOf(command: string, args: readonly string[]): string {
  return command === "/bin/sh" ? (args[2] ?? "") : command
}

/** A clipboard on a system without programs, except those that `answers` gives an answer for. */
function open(options: Partial<ClipboardOptions>, answers: Record<string, number | ToolError>) {
  const calls: { command: string; args: string[]; input: string }[] = []
  const sequences: string[] = []
  const clipboard = createClipboard({
    platform: "linux",
    env: {},
    terminal: (sequence) => sequences.push(sequence),
    run: async (command, args, input): Promise<ToolResult> => {
      calls.push({ command, args, input })
      const answer = answers[toolOf(command, args)] ?? 127
      if (answer instanceof ToolError) {
        throw answer
      }
      return { status: answer, stdout: "", stderr: `cannot copy ${input}` }
    },
    ...options,
  })
  return { clipboard, calls, sequences, tools: () => calls.map((c) => toolOf(c.command, c.args)) }
}

/** The text an OSC 52 sequence asks to copy. */
function copiedBy(sequence = ""): string {
  const [start, end] = ["\x1b]52;c;", "\x07"]
  assert.ok(sequence.startsWith(start) && sequence.endsWith(end))
  return Buffer.from(sequence.slice(start.length, -end.length), "base64").toString("utf8")
}

describe("the tool of each system", () => {
  test("macOS: pbcopy, in a locale where it reads UTF-8", async () => {
    const { clipboard, calls, sequences } = open({ platform: "darwin" }, { "/usr/bin/env": 0 })
    await clipboard.write(sample)
    const args = ["LC_ALL=en_US.UTF-8", "/usr/bin/pbcopy"]
    assert.deepEqual(calls, [{ command: "/usr/bin/env", args, input: sample }])
    assert.deepEqual(sequences, [])
  })

  for (const [title, env, installed, tried] of [
    ["Wayland: wl-copy", wayland, ["wl-copy", "xclip", "xsel"], ["wl-copy"]],
    ["Wayland without wl-copy: xclip", wayland, ["xclip", "xsel"], ["wl-copy", "xclip"]],
    ["X11: xclip", x11, ["wl-copy", "xclip", "xsel"], ["xclip"]],
    ["X11 without xclip: xsel", x11, ["wl-copy", "xsel"], ["xclip", "xsel"]],
  ] as const) {
    test(title, async () => {
      const answers = Object.fromEntries(installed.map((name) => [name, 0]))
      const { clipboard, calls, sequences, tools } = open({ env }, answers)
      await clipboard.write(sample)
      assert.deepEqual(tools(), tried)
      assert.equal(calls.at(-1)?.input, sample)
      assert.deepEqual(sequences, [])
    })
  }

  test("Linux tools write to the clipboard, and their output goes nowhere", async () => {
    const { clipboard, calls } = open({ env: wayland }, { xsel: 0 })
    await clipboard.write(sample)
    const script = 'exec "$0" "$@" >/dev/null 2>&1'
    assert.deepEqual(
      calls.map(({ args }) => args),
      [
        ["-c", script, "wl-copy", "--type", "text/plain"],
        ["-c", script, "xclip", "-selection", "clipboard"],
        ["-c", script, "xsel", "--clipboard", "--input"],
      ],
    )
  })

  test("Windows: PowerShell, with the text in base64 on its input", async () => {
    const powershell = "D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"
    const env = { SystemRoot: "D:\\Win" }
    const { clipboard, calls } = open({ platform: "win32", env }, { [powershell]: 0 })
    await clipboard.write(sample)
    const [call] = calls
    assert.ok(call)
    assert.equal(Buffer.from(call.input, "base64").toString("utf8"), sample)
    const script = Buffer.from(call.args.at(-1) ?? "", "base64").toString("utf16le")
    assert.equal(script, windowsCopyScript)
  })

  test("the text is never an argument", async () => {
    for (const platform of ["darwin", "linux", "win32"] as const) {
      const { clipboard, calls } = open({ platform, env: wayland }, {})
      await clipboard.write("s3cret")
      assert.ok(calls.length > 0)
      assert.ok(!JSON.stringify(calls.map(({ args }) => args)).includes("s3cret"))
    }
  })
})

describe("through the terminal", () => {
  test("when no tool is installed", async () => {
    for (const platform of ["darwin", "linux", "win32"] as const) {
      const { clipboard, calls, sequences } = open({ platform, env: x11 }, {})
      await clipboard.write(sample)
      assert.ok(calls.length > 0)
      assert.equal(sequences.length, 1)
      assert.equal(copiedBy(sequences[0]), sample)
    }
  })

  test("when the tool cannot be started", async () => {
    const answers = { "/usr/bin/env": new ToolError("not-found", "/usr/bin/env") }
    const { clipboard, sequences } = open({ platform: "darwin" }, answers)
    await clipboard.write(sample)
    assert.equal(copiedBy(sequences[0]), sample)
  })

  test("without a screen, since the tools of Linux need one", async () => {
    const { clipboard, calls, sequences } = open({ env: { DISPLAY: "" } }, { xclip: 0 })
    await clipboard.write(sample)
    assert.deepEqual(calls, [])
    assert.equal(copiedBy(sequences[0]), sample)
  })

  for (const variable of ["SSH_TTY", "SSH_CONNECTION"]) {
    test(`first when ${variable} is set`, async () => {
      const env = { ...x11, [variable]: "set" }
      const { clipboard, calls, sequences } = open({ env }, { xclip: 0 })
      await clipboard.write(sample)
      assert.deepEqual(calls, [])
      assert.equal(copiedBy(sequences[0]), sample)
    })
  }

  test("the bytes, plain and for tmux", async () => {
    const plain = open({}, {})
    await plain.clipboard.write("é\n")
    await plain.clipboard.write("")
    assert.deepEqual(plain.sequences, ["\x1b]52;c;w6kK\x07", "\x1b]52;c;\x07"])
    const tmux = open({ env: { TMUX: "/tmp/tmux-501/default,1,0" } }, {})
    await tmux.clipboard.write("é\n")
    assert.deepEqual(tmux.sequences, ["\x1bPtmux;\x1b\x1b]52;c;w6kK\x07\x1b\\"])
  })

  test("up to the size terminals take, and not more", async () => {
    // Three bytes make four characters of base64.
    const longest = "x".repeat(Math.floor(terminalLimit / 4) * 3)
    const local = open({}, {})
    await local.clipboard.write(longest)
    assert.equal(copiedBy(local.sequences[0]), longest)
    await assert.rejects(local.clipboard.write(`${longest}x`), {
      message:
        "The text is too long to copy through the terminal. Install wl-clipboard on Wayland, or xclip or xsel on X11.",
    })
    const remote = open({ env: { SSH_TTY: "/dev/pts/0" } }, {})
    await assert.rejects(remote.clipboard.write(`${longest}x`), {
      message: "The text is too long to copy through the terminal. Copy a smaller part.",
    })
    assert.equal(local.sequences.length + remote.sequences.length, 1)
  })
})

describe("when nothing works, a sentence says what to do", () => {
  for (const [platform, env, message] of [
    [
      "linux",
      x11,
      "No clipboard tool was found. Install wl-clipboard on Wayland, or xclip or xsel on X11.",
    ],
    ["darwin", {}, "No clipboard tool was found. Check that /usr/bin/pbcopy exists."],
    ["win32", {}, "No clipboard tool was found. Check that Windows PowerShell is installed."],
    [
      "darwin",
      { SSH_TTY: "/dev/ttys1" },
      "Through SSH, only a terminal can copy. Run PostuiSQL in one.",
    ],
  ] as const) {
    test(message, async () => {
      const { clipboard } = open({ platform, env, terminal: null }, {})
      await assert.rejects(clipboard.write(sample), { message })
    })
  }

  test("a tool that fails: nothing else is tried, and the text is not in the message", async () => {
    const { clipboard, sequences, tools } = open({ env: x11 }, { xclip: 1, xsel: 0 })
    await assert.rejects(clipboard.write("s3cret"), {
      message: "xclip failed (code 1). Check that DISPLAY names your screen.",
    })
    assert.deepEqual(tools(), ["xclip"])
    assert.deepEqual(sequences, [])
  })

  test("a tool that does not answer", async () => {
    const answers = { "/usr/bin/env": new ToolError("timeout", "/usr/bin/env") }
    const { clipboard } = open({ platform: "darwin" }, answers)
    await assert.rejects(clipboard.write(sample), {
      message: "pbcopy did not answer in time. Try again.",
    })
  })
})

/** A clipboard whose programs give these answers to who reads it. The others are not installed. */
function readable(
  options: Partial<ClipboardOptions>,
  answers: Record<string, Partial<ProgramOutput>>,
) {
  const calls: { command: string; args: string[] }[] = []
  const clipboard = createClipboard({
    platform: "linux",
    env: {},
    terminal: null,
    readWith: (command, args) => {
      calls.push({ command, args })
      return { status: null, text: "", late: false, ...answers[command] }
    },
    ...options,
  })
  return { clipboard, calls }
}

describe("reading", () => {
  test("macOS: pbpaste, in a locale where it writes UTF-8", () => {
    const answers = { "/usr/bin/env": { status: 0, text: sample } }
    const { clipboard, calls } = readable({ platform: "darwin" }, answers)
    assert.equal(clipboard.read(), sample)
    const args = ["LC_ALL=en_US.UTF-8", "/usr/bin/pbpaste"]
    assert.deepEqual(calls, [{ command: "/usr/bin/env", args }])
  })

  test("Windows: PowerShell, which gives the text in base64", () => {
    const command = "D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"
    const text = Buffer.from(sample, "utf8").toString("base64")
    const options = { platform: "win32", env: { SystemRoot: "D:\\Win" } } as const
    const { clipboard, calls } = readable(options, { [command]: { status: 0, text } })
    assert.equal(clipboard.read(), sample)
    const script = Buffer.from(calls[0]?.args.at(-1) ?? "", "base64").toString("utf16le")
    assert.equal(script, windowsPasteScript)
  })

  for (const [title, env, installed, tried] of [
    ["Wayland: wl-paste", wayland, ["wl-paste", "xclip", "xsel"], ["wl-paste"]],
    ["Wayland without wl-paste: xclip", wayland, ["xclip"], ["wl-paste", "xclip"]],
    ["X11: xclip", x11, ["wl-paste", "xclip", "xsel"], ["xclip"]],
    ["X11 without xclip: xsel", x11, ["xsel"], ["xclip", "xsel"]],
  ] as const) {
    test(title, () => {
      const answers = Object.fromEntries(installed.map((name) => [name, { status: 0, text: "x" }]))
      const { clipboard, calls } = readable({ env }, answers)
      assert.equal(clipboard.read(), "x")
      assert.deepEqual(
        calls.map(({ command }) => command),
        tried,
      )
    })
  }

  for (const [title, options, answer, message] of [
    [
      "no tool",
      { env: x11 },
      {},
      "No tool can read it. Paste with the keys of your terminal, in insert mode.",
    ],
    [
      "a tool that gives no text",
      { env: x11 },
      { status: 1 },
      "xclip gave no text. Copy a text first, and check that DISPLAY names your screen.",
    ],
    [
      "a tool that does not answer",
      { env: x11 },
      { late: true },
      "xclip did not answer in time. Copy a text first, and check that DISPLAY names your screen.",
    ],
    [
      "another computer, through SSH",
      { env: { ...x11, SSH_TTY: "/dev/pts/0" } },
      { status: 0, text: "of the server" },
      "Through SSH, only what was copied in PostuiSQL can be read. Paste with the keys of your terminal, in insert mode.",
    ],
  ] as const) {
    test(`${title}: a sentence says what to do`, () => {
      const { clipboard } = readable(options, { xclip: answer })
      assert.throws(() => clipboard.read(), { message })
    })
  }

  test("what went to the terminal, which gives nothing back, is given from here", async () => {
    for (const env of [{}, { ...x11, SSH_TTY: "/dev/pts/0" }]) {
      const { clipboard, calls } = readable({ env, terminal: () => {} }, {})
      await clipboard.write(sample)
      assert.equal(clipboard.read(), sample)
      assert.deepEqual(calls, [])
    }
  })

  test("what is being copied is given from here, then by the system", async () => {
    const answers = { xclip: { status: 0, text: "of the system" } }
    const run = async () => ({ status: 0, stdout: "", stderr: "" })
    const { clipboard } = readable({ env: x11, run }, answers)
    const first = clipboard.write("a")
    const second = clipboard.write("b")
    assert.equal(clipboard.read(), "b")
    await Promise.all([first, second])
    assert.equal(clipboard.read(), "of the system")
  })

  test("what could not be copied is given from here", async () => {
    const run = async () => ({ status: 1, stdout: "", stderr: "" })
    const { clipboard } = readable({ env: x11, run }, { xclip: { status: 0, text: "older" } })
    await assert.rejects(clipboard.write("a"))
    assert.equal(clipboard.read(), "a")
  })
})

test("texts are copied one at a time, without those a newer one replaces", async () => {
  const inputs: string[] = []
  let running = 0
  const clipboard = createClipboard({
    platform: "darwin",
    env: {},
    terminal: null,
    run: async (_command, _args, input) => {
      running++
      assert.equal(running, 1)
      await new Promise((resolve) => setImmediate(resolve))
      running--
      inputs.push(input)
      return { status: input === "fails" ? 1 : 0, stdout: "", stderr: "" }
    },
  })
  const first = clipboard.write("fails")
  // Lets the first one start.
  await Promise.resolve()
  const others = ["b", "c", "last"].map((text) => clipboard.write(text))
  await assert.rejects(first, /pbcopy failed/)
  await Promise.all(others)
  assert.deepEqual(inputs, ["fails", "last"])
})
