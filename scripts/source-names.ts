// Gives the sources short names in an executable: `src/main.ts`, not their path on this machine.
//
// An executable of scriptc names the file of each function, for the stacks of errors. scriptc 0.6.0
// writes absolute paths, more than 5,000 in the app: they tell the home folder of who built it, and a
// longer one makes a larger executable. It can only give other names in a library (`file_prefix_map`).
//
// So the build has two halves, with options that scriptc has for its own development. The first one
// stops at the lowered program, a file where each name is written once. The second one starts from it,
// once the names are short. `import.meta` keeps the real paths: the app must not have any.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, relative, resolve, sep } from "node:path"
import type { End } from "./run.ts"
import { runScriptc } from "./scriptc.ts"

/** What scriptc writes in the place of the folder that has all the sources, when it finds it. */
const placeholder = "scriptc:root/"

/** The first bytes of a lowered program, then the version of its format. */
const magic = Buffer.from("SCLP\x01", "latin1")

const slashed = (path: string) => path.replaceAll("\\", "/")

/** The number at a place, 7 bits in each byte, the low ones first, and where it ends. */
function numberAt(bytes: Buffer, start: number): { value: number; end: number } {
  let value = 0
  let scale = 1
  for (let at = start; ; at++) {
    const byte = bytes[at]
    if (byte === undefined) {
      throw new Error("The lowered program of scriptc ends too early.")
    }
    value += (byte % 0x80) * scale
    scale *= 0x80
    if (byte < 0x80) {
      return { value, end: at + 1 }
    }
  }
}

/** What comes before a function in JSON: its form, then that its text is not one the file has. */
const jsonFunction = Buffer.from([1, 0])

/** Reads the function whose JSON starts at a place, or null when something else is there. */
function jsonFunctionAt(bytes: Buffer, start: number): { text: string; end: number } | null {
  // The bytes before may stand for anything, so these may be the last ones.
  if (bytes.subarray(start, start + 8).every((byte) => byte >= 0x80)) {
    return null
  }
  const { value, end: first } = numberAt(bytes, start)
  const end = first + value / 2
  const isObject = bytes[first] === 0x7b && bytes[end - 1] === 0x7d
  if (value % 2 === 1 || end > bytes.length || !isObject) {
    return null
  }
  const text = bytes.toString("utf8", first, end)
  try {
    JSON.parse(text)
    return { text, end }
  } catch {
    return null
  }
}

/** Reads a lowered program from its start, and copies it with other strings. */
class Rewriter {
  readonly #bytes: Buffer
  readonly #parts: Buffer[] = []
  #offset = 0

  constructor(bytes: Buffer) {
    this.#bytes = bytes
  }

  /** Copies the next bytes. */
  copy(count: number): void {
    if (this.#offset + count > this.#bytes.length) {
      throw new Error("The lowered program of scriptc ends too early.")
    }
    this.#parts.push(this.#bytes.subarray(this.#offset, this.#offset + count))
    this.#offset += count
  }

  #read(): number {
    const { value, end } = numberAt(this.#bytes, this.#offset)
    this.#offset = end
    return value
  }

  #write(value: number): void {
    const bytes: number[] = []
    let rest = value
    while (rest >= 0x80) {
      bytes.push((rest % 0x80) + 0x80)
      rest = Math.floor(rest / 0x80)
    }
    this.#parts.push(Buffer.from([...bytes, rest]))
  }

  /** Copies a number, and returns it. */
  number(): number {
    const value = this.#read()
    this.#write(value)
    return value
  }

  /**
   * Copies a string, changed by `change`, and returns what it was. A string that the file already has
   * is only its place there, and a string that is no UTF-8 is never a name: both stay, and give null.
   */
  string(change: (text: string) => string = (text) => text): string | null {
    if (this.number() > 0) {
      return null
    }
    const spelled = this.#read()
    const count = Math.floor(spelled / 2)
    if (spelled % 2 === 1) {
      this.#write(spelled)
      this.copy(count)
      return null
    }
    const text = this.#bytes.toString("utf8", this.#offset, this.#offset + count)
    const changed = change(text)
    if (changed === text) {
      this.#write(spelled)
      this.copy(count)
      return text
    }
    const bytes = Buffer.from(changed, "utf8")
    this.#write(bytes.length * 2)
    this.#parts.push(bytes)
    this.#offset += count
    return text
  }

  /**
   * Copies the functions, which are the rest, and returns the new file. Most are in a form that only
   * scriptc reads, and name their file by its place in the file. Those in JSON are changed by `change`.
   */
  finish(change: (json: string) => string): Buffer {
    let at = this.#bytes.indexOf(jsonFunction, this.#offset)
    while (at !== -1) {
      const start = at + jsonFunction.length
      const found = jsonFunctionAt(this.#bytes, start)
      if (found !== null) {
        this.copy(start - this.#offset)
        const bytes = Buffer.from(change(found.text), "utf8")
        this.#write(bytes.length * 2)
        this.#parts.push(bytes)
        this.#offset = found.end
      }
      at = this.#bytes.indexOf(jsonFunction, found === null ? at + 1 : found.end)
    }
    this.copy(this.#bytes.length - this.#offset)
    return Buffer.concat(this.#parts)
  }
}

/** What the names of the sources start with, and what each start becomes. */
function startsOf(root: string, entry: string, recorded: string): [from: string, to: string][] {
  const folder = root.endsWith(sep) ? root : root + sep
  const starts: [string, string][] = [
    [folder, ""],
    // On Windows, scriptc writes the same folder with slashes.
    [slashed(folder), ""],
  ]
  if (!recorded.startsWith(placeholder)) {
    return starts
  }
  // The placeholder is the folder of all the sources: in the project, or above it.
  const known = slashed(recorded.slice(placeholder.length))
  if (entry.endsWith(known)) {
    starts.push([placeholder, entry.slice(0, entry.length - known.length)])
  } else if (known.endsWith(entry)) {
    starts.push([placeholder + known.slice(0, known.length - entry.length), ""])
  }
  return starts
}

/**
 * Returns a lowered program where the sources of a project are named from its folder.
 *
 * @param root the absolute path of the project.
 * @param entry the path of the entry from there, with slashes.
 */
export function shortenNames(program: Buffer, root: string, entry: string): Buffer {
  if (!program.subarray(0, magic.length).equals(magic)) {
    throw new Error(
      "scriptc writes its lowered programs in another format than 0.6.0 did. Change scripts/source-names.ts to read it.",
    )
  }
  const rewriter = new Rewriter(program)
  rewriter.copy(magic.length)
  // What it was made with, and the version of what it holds.
  rewriter.string()
  rewriter.number()
  const manifest: { entry: string } = JSON.parse(rewriter.string() ?? "{}")
  const starts = startsOf(root, entry, manifest.entry)
  // The files that were read. The second half is told to take the program without looking at them.
  for (let parts = rewriter.number(); parts > 0; parts--) {
    rewriter.string()
  }
  for (let sources = rewriter.number(); sources > 0; sources--) {
    rewriter.string((name) => {
      const start = starts.find(([from]) => name.startsWith(from))
      return start === undefined ? name : start[1] + slashed(name.slice(start[0].length))
    })
    rewriter.string()
  }
  const inJson = (start: string) => JSON.stringify(start).slice(0, -1)
  const shortenJson = (json: string) => {
    let text = json
    for (const [from, to] of starts) {
      for (const key of ["file", "sourceFile"]) {
        text = text.replaceAll(`"${key}":${inJson(from)}`, () => `"${key}":${inJson(to)}`)
      }
    }
    return text
  }
  // The program without its functions.
  rewriter.string(shortenJson)
  return rewriter.finish(shortenJson)
}

/** Whether scriptc says that the program was made for another build: it always was, for this one. */
const isExpected = (line: string) => line.startsWith("scriptc: warning: --from-lowered: ")

/**
 * Builds an executable that names its sources from the folder of the project, and prints what scriptc
 * says. Returns how it ended.
 *
 * @param options those of scriptc that both halves need.
 * @param executableOptions those that only an executable takes.
 * @param root the folder of the project, which has the entry.
 */
export async function buildWithShortNames(
  entry: string,
  output: string,
  options: readonly string[],
  executableOptions: readonly string[],
  root = ".",
): Promise<End> {
  const parts = `${output}.parts`
  rmSync(parts, { recursive: true, force: true })
  mkdirSync(parts, { recursive: true })
  try {
    const lowered = join(parts, "lowered")
    // It has no way to write only the lowered program: the other file is the fastest to make.
    const unused = ["--emit=ir", "-o", join(parts, "unused.json")]
    const first = await runScriptc(
      ["build", entry, ...unused, "--emit-lowered", lowered, ...options],
      "pipe",
    )
    if (first.status !== 0) {
      process.stdout.write(first.stdout)
      process.stderr.write(first.stderr)
      return first
    }
    const folder = resolve(root)
    const name = slashed(relative(folder, resolve(entry)))
    writeFileSync(lowered, shortenNames(readFileSync(lowered), folder, name))
    const from = ["--from-lowered", lowered, "--from-lowered-accept", "options,inputs"]
    const second = await runScriptc(
      ["build", entry, "-o", output, ...from, ...options, ...executableOptions],
      "pipe",
    )
    process.stdout.write(second.stdout)
    // With the warnings of the first half, which the lowered program has.
    process.stderr.write(
      second.stderr
        .split("\n")
        .filter((line) => !isExpected(line))
        .join("\n"),
    )
    return second
  } finally {
    rmSync(parts, { recursive: true, force: true })
  }
}

/**
 * The folders of this machine that an executable names: that of the project, and the home folder.
 *
 * @param executable its path.
 * @param root the absolute path of the project.
 */
export function foldersIn(executable: string, root: string, home = homedir()): string[] {
  const bytes = readFileSync(executable)
  return [root, home].filter((folder) =>
    // A folder ends with a separator, so that `/home/ada` is not found in `/home/adam`.
    [folder + sep, `${slashed(folder)}/`].some((name) => bytes.includes(name)),
  )
}
