import type { ConnectionTarget } from "../connection.ts"
import type { ScopedRef } from "../scope.ts"
import type {
  Clipboard,
  Clock,
  EditedText,
  ExternalEditor,
  FileEntry,
  FileReader,
  FileService,
  FileWriter,
  FoundPassword,
  SecretService,
  SecretStatus,
  TextLanguage,
} from "../services.ts"
import { Gate } from "./gate.ts"

/** A keychain in memory. */
export class FakeSecrets extends Gate implements SecretService {
  /** Set it to see the app without a keychain: reading then finds nothing and writing fails. */
  state: SecretStatus = { available: true }
  /** What `PGPASSWORD` or the pgpass file would give. */
  fallback: FoundPassword | null = null
  private passwords = new Map<string, string>()

  async status(): Promise<SecretStatus> {
    return this.state
  }

  async get(profile: ScopedRef): Promise<string | null> {
    await this.pass()
    return this.state.available ? (this.passwords.get(this.key(profile)) ?? null) : null
  }

  async set(profile: ScopedRef, password: string): Promise<void> {
    await this.pass()
    if (!this.state.available) {
      throw new Error(this.state.reason)
    }
    this.passwords.set(this.key(profile), password)
  }

  async remove(profile: ScopedRef): Promise<void> {
    await this.pass()
    this.passwords.delete(this.key(profile))
  }

  async find(_target: ConnectionTarget, profile: ScopedRef | null): Promise<FoundPassword | null> {
    const password = profile === null ? null : await this.get(profile)
    return password === null ? this.fallback : { password, source: "keychain" }
  }

  private key({ scope, name }: ScopedRef): string {
    return `${scope}/${name}`
  }
}

/** A clipboard in memory. */
export class FakeClipboard extends Gate implements Clipboard {
  /** The last text copied. */
  text = ""
  /** Why it cannot be read, as a sentence, or null. */
  unreadable: string | null = null
  /** The text that is not copied yet, or that could not be. */
  private kept: string | null = null

  async write(text: string): Promise<void> {
    this.kept = text
    await this.pass()
    this.text = text
    this.kept = null
  }

  read(): string {
    if (this.unreadable !== null) {
      throw new Error(this.unreadable)
    }
    return this.kept ?? this.text
  }
}

/** An external editor that answers at once, without a program. */
export class FakeExternalEditor extends Gate implements ExternalEditor {
  /** The texts it was given, with the command of the settings. */
  readonly calls: { readonly text: string; readonly command: string | null }[] = []
  /** The language of the last text it was given. */
  language: TextLanguage | null = null
  /** What the user does in the editor. By default, nothing. */
  answer: (text: string, command: string | null) => EditedText | Promise<EditedText> = (text) => ({
    saved: true,
    text,
  })

  async edit(
    text: string,
    command: string | null,
    language: TextLanguage = "sql",
  ): Promise<EditedText> {
    this.calls.push({ text, command })
    this.language = language
    await this.pass()
    return this.answer(text, command)
  }
}

/** Time that only passes when a test says so. */
export class FakeClock implements Clock {
  private time: number
  private timers: { at: number; callback: () => void }[] = []

  /** @param start defaults to 30 December 2026 at 12:00 UTC, just after the last order. */
  constructor(start: number = Date.UTC(2026, 11, 30, 12)) {
    this.time = start
  }

  now(): number {
    return this.time
  }

  after(delayMs: number, callback: () => void): () => void {
    const timer = { at: this.time + Math.max(0, delayMs), callback }
    this.timers.push(timer)
    return () => {
      this.timers = this.timers.filter((other) => other !== timer)
    }
  }

  /** Moves forward and calls back what was due meanwhile, in order. */
  advance(ms: number): void {
    const end = this.time + ms
    for (;;) {
      const due = this.timers.filter((timer) => timer.at <= end)
      const next = due.reduce<(typeof due)[number] | null>(
        (first, timer) => (first === null || timer.at < first.at ? timer : first),
        null,
      )
      if (next === null) {
        break
      }
      this.timers = this.timers.filter((timer) => timer !== next)
      this.time = next.at
      next.callback()
    }
    this.time = end
  }
}

/** The path of a file from a folder, or null when it is not inside. */
function pathFrom(folder: string, file: string): string | null {
  const isInside = file.startsWith(folder) && /^[\\/]/.test(file.slice(folder.length))
  return isInside ? file.slice(folder.length + 1) : null
}

/** How many characters a fake file gives at a time. */
const readTogether = 1000

/** Files in memory, with `/` between folders, or `\` as on Windows. */
export class FakeFiles extends Gate implements FileService {
  /** The content of each file by path. */
  readonly contents = new Map<string, string>()
  /** How many files are being written, neither finished nor discarded. */
  writing = 0

  async readText(path: string): Promise<string | null> {
    await this.pass()
    return this.contents.get(path) ?? null
  }

  /** Gives a few characters at a time. `pause` and `failNext` also work on each part that is read. */
  async openReader(path: string): Promise<FileReader | null> {
    await this.pass()
    const text = this.contents.get(path)
    if (text === undefined) {
      return null
    }
    let at = 0
    return {
      read: async () => {
        await this.pass()
        const part = text.slice(at, at + readTogether)
        at += part.length
        return part === "" ? null : part
      },
      close: async () => {
        at = text.length
      },
    }
  }

  async writeText(path: string, text: string): Promise<void> {
    await this.pass()
    this.contents.set(path, text)
  }

  async appendText(path: string, text: string): Promise<void> {
    await this.pass()
    this.contents.set(path, (this.contents.get(path) ?? "") + text)
  }

  async changeText(path: string, change: (text: string) => string | null): Promise<void> {
    await this.pass()
    const text = this.contents.get(path)
    const changed = text === undefined ? null : change(text)
    if (changed !== null) {
      this.contents.set(path, changed)
    }
  }

  /** `pause` and `failNext` also work on each part that is written. */
  async openWriter(path: string): Promise<FileWriter> {
    await this.pass()
    const parts: string[] = []
    this.writing++
    let isOver = false
    const end = () => {
      this.writing -= isOver ? 0 : 1
      isOver = true
    }
    return {
      write: async (text) => {
        await this.pass()
        parts.push(text)
      },
      finish: async () => {
        await this.pass()
        this.contents.set(path, parts.join(""))
        end()
      },
      discard: async () => end(),
    }
  }

  async kindOf(path: string): Promise<FileEntry["kind"] | null> {
    await this.pass()
    if (this.contents.has(path)) {
      return "file"
    }
    const isFolder = [...this.contents.keys()].some((file) => pathFrom(path, file) !== null)
    return isFolder ? "directory" : null
  }

  async list(path: string): Promise<readonly FileEntry[]> {
    await this.pass()
    const folder = path.replace(/[\\/]$/, "")
    const entries = new Map<string, FileEntry>()
    for (const file of this.contents.keys()) {
      const inside = pathFrom(folder, file)
      if (inside !== null) {
        const [name = "", ...rest] = inside.split(/[\\/]/)
        entries.set(name, { name, kind: rest.length === 0 ? "file" : "directory" })
      }
    }
    return [...entries.values()].sort((a, b) => (a.name < b.name ? -1 : 1))
  }

  async remove(path: string): Promise<void> {
    await this.pass()
    this.contents.delete(path)
  }
}
