// Stand-ins for the system keychain tools, answering as the real ones were observed to.
import type { ToolResult, ToolRunner } from "../../src/config/run-tool.ts"

/** A fake tool with its entries and every call it received. */
export type FakeTool = {
  run: ToolRunner
  /** Secrets by `service|account`. */
  entries: Map<string, string>
  calls: { command: string; args: string[]; input: string }[]
}

function result(status: number, stdout: string, stderr: string): ToolResult {
  return { status, stdout, stderr }
}

function fakeTool(
  answer: (entries: Map<string, string>, args: string[], input: string) => ToolResult,
): FakeTool {
  const entries = new Map<string, string>()
  const calls: FakeTool["calls"] = []
  return {
    entries,
    calls,
    run: async (command, args, input) => {
      calls.push({ command, args, input })
      return answer(entries, args, input)
    },
  }
}

/** The word after an option. */
function option(args: string[], name: string): string {
  const index = args.indexOf(name)
  return index < 0 ? "" : (args[index + 1] ?? "")
}

/** Splits a line as `security -i` does: spaces, double quotes and backslashes. */
function splitLine(line: string): string[] {
  const words: string[] = []
  let word = ""
  let started = false
  let quoted = false
  for (let index = 0; index < line.length; index++) {
    const character = line.charAt(index)
    if (character === "\\") {
      index++
      word += line.charAt(index)
      started = true
    } else if (character === '"') {
      quoted = !quoted
      started = true
    } else if (!quoted && (character === " " || character === "\n")) {
      if (started) {
        words.push(word)
      }
      word = ""
      started = false
    } else {
      word += character
      started = true
    }
  }
  return words
}

/** The `password:` line of `security -g`, which shows anything but plain text in hexadecimal. */
function securityPassword(secret: string): string {
  if (/^[ -[\]-~]*$/.test(secret)) {
    return secret === "" ? "password: \n" : `password: "${secret}"\n`
  }
  return `password: 0x${Buffer.from(secret, "utf8").toString("hex").toUpperCase()}  "..."\n`
}

/** macOS `security`. */
export function fakeSecurity(): FakeTool {
  return fakeTool((entries, args, input) => {
    const words = args[0] === "-i" ? splitLine(input) : args
    const id = `${option(words, "-s")}|${option(words, "-a")}`
    if (words[0] === "add-generic-password") {
      entries.set(id, Buffer.from(option(words, "-X"), "hex").toString("utf8"))
      return result(0, "", "")
    }
    const secret = entries.get(id)
    if (secret === undefined) {
      return result(44, "", "security: The specified item could not be found in the keychain.\n")
    }
    if (words[0] === "delete-generic-password") {
      entries.delete(id)
      return result(0, "", "password has been deleted.\n")
    }
    return result(0, 'keychain: "login.keychain-db"\n', securityPassword(secret))
  })
}

/**
 * Linux `secret-tool`, which ends with 1 and no message when nothing matches, and refuses
 * arguments that are not ASCII when the locale is not UTF-8.
 */
export function fakeSecretTool(): FakeTool {
  return fakeTool((entries, args, input) => {
    if (args.some((arg) => !/^[ -~]*$/.test(arg))) {
      return result(2, "", "Invalid byte sequence in conversion input\n")
    }
    const id = `${option(args, "service")}|${option(args, "account")}`
    if (args[0] === "store") {
      entries.set(id, input)
      return result(0, "", "")
    }
    if (args[0] === "clear") {
      entries.delete(id)
      return result(0, "", "")
    }
    const secret = entries.get(id)
    return secret === undefined ? result(1, "", "") : result(0, secret, "")
  })
}

/** Windows PowerShell running our credential script. */
export function fakePowerShell(): FakeTool {
  return fakeTool((entries, _args, input) => {
    const lines = input.split("\n").map((line) => Buffer.from(line, "base64").toString("utf8"))
    const [action = "", target = "", account = "", secret = ""] = lines
    const id = `${target.slice(0, target.length - account.length - 1)}|${account}`
    if (action === "set") {
      entries.set(id, secret)
      return result(0, "", "")
    }
    const found = entries.get(id)
    if (found === undefined) {
      return result(44, "", "")
    }
    if (action === "delete") {
      entries.delete(id)
      return result(0, "", "")
    }
    return result(0, Buffer.from(found, "utf8").toString("base64"), "")
  })
}
