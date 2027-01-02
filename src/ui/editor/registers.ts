// The registers of the editor: where yanks and deletions go, by name, and where they are read again.
// The names and the rules are those of vim 9.1. Nothing is kept for a name before it is used.
import type { SelectionMode } from "./buffer.ts"

/** A text that was yanked or deleted. */
export interface RegisterText {
  /** In `line` mode, the lines without the break after the last one. */
  readonly text: string
  /** `line` when whole lines were taken, which are put back as lines. */
  readonly mode: SelectionMode
}

/** The text for other programs, and for a line being typed: whole lines end with a line break. */
export function plainTextOf({ text, mode }: RegisterText): string {
  return mode === "line" ? `${text}\n` : text
}

/** A text of another program. As in vim, one that ends with a line break is whole lines. */
export function fromPlainText(text: string): RegisterText {
  return text.endsWith("\n")
    ? { text: text.slice(0, -1), mode: "line" }
    : { text, mode: "character" }
}

/** The register that keeps nothing. */
export const blackHole = "_"

/** The register of the clipboard. `*` is another name for it: PostuiSQL only knows one clipboard. */
export const clipboardRegister = "+"

/** The registers that can hold something, in the order of their list. */
export const registerNames = '"0123456789abcdefghijklmnopqrstuvwxyz-+'

/** The name that a register is kept under: a capital is another way to write to the same one. */
export function registerName(name: string): string {
  return name === "*" ? clipboardRegister : name.toLowerCase()
}

/** Whether `name` is that of a register. */
export function isRegister(name: string): boolean {
  return name === blackHole || (name.length === 1 && registerNames.includes(registerName(name)))
}

/** The register that `.` uses after `name`: as in vim, it goes from `"1` to `"9`. */
export function nextRegister(name: string): string {
  return /^[1-8]$/.test(name) ? String(Number(name) + 1) : name
}

/** The name that what is written to a register is kept under. */
function keptName(name: string): string {
  return name === '"' ? "0" : registerName(name)
}

/** Whether what is written to a register is added to it. */
function isAdded(name: string): boolean {
  return /^[A-Z]$/.test(name)
}

/** `taken` after what the register has. When one of them is lines, both are. */
function added(before: RegisterText, taken: RegisterText): RegisterText {
  return before.mode === "line" || taken.mode === "line"
    ? { text: `${before.text}\n${taken.text}`, mode: "line" }
    : { text: before.text + taken.text, mode: "character" }
}

/** What was yanked and deleted. Editors that share one put what was taken in the others. */
export class Registers {
  /**
   * The register that the unnamed one stands for: that of what was yanked or deleted last, unless it
   * was thrown away. As in vim, a macro that is recorded there is then what it holds.
   */
  #lastName = "0"
  #named: Map<string, RegisterText> | undefined

  get #last(): RegisterText | undefined {
    return this.#named?.get(this.#lastName)
  }

  /** The text of the unnamed register. */
  get text(): string {
    return this.#last?.text ?? ""
  }

  /** What the unnamed register holds, or undefined when it is empty. */
  get mode(): SelectionMode | undefined {
    return this.#last?.mode
  }

  /** The text of the unnamed register for other programs. */
  get plainText(): string {
    return this.#last === undefined ? "" : plainTextOf(this.#last)
  }

  /** What a register holds: the unnamed one without a name. Undefined when it is empty. */
  get(name: string | undefined): RegisterText | undefined {
    return name === undefined || name === '"' ? this.#last : this.#named?.get(registerName(name))
  }

  /** Keeps what was yanked in a register: in `"0` without a name. */
  yank(name: string | undefined, taken: RegisterText): void {
    this.#lastName = this.#write(name ?? "0", taken)
  }

  /** Keeps the keys of a macro, or adds them when the name is a capital. Without any, it is empty. */
  record(name: string, keys: string): void {
    const kept = keptName(name)
    const before = isAdded(name) ? this.#named?.get(kept) : undefined
    if (before !== undefined) {
      this.#set(kept, { text: before.text + keys, mode: before.mode })
    } else if (keys === "") {
      this.#named?.delete(kept)
    } else {
      this.#set(kept, { text: keys, mode: "character" })
    }
  }

  /**
   * Keeps what was deleted. Lines, and all that was given a name, go to `"1`, whose text goes to `"2`
   * and so on up to `"9`. A part of a line goes to `"-`.
   *
   * @param isFar whether a motion such as a search took it, for which `"1` is used too.
   */
  delete(name: string | undefined, taken: RegisterText, isFar: boolean): void {
    const isPart = name === undefined && taken.mode === "character" && !taken.text.includes("\n")
    if (name !== undefined) {
      this.#write(name, taken)
    }
    if (!isPart || isFar) {
      for (let number = 9; number > 1; number--) {
        const text = this.#named?.get(String(number - 1))
        if (text !== undefined) {
          this.#set(String(number), text)
        } else {
          // An empty one moves too.
          this.#named?.delete(String(number))
        }
      }
      this.#set("1", taken)
    }
    if (isPart) {
      this.#set("-", taken)
    }
    this.#lastName = isPart ? "-" : "1"
  }

  /** Remembers what was copied to the clipboard, which does not say whether it was whole lines. */
  copied(taken: RegisterText): void {
    this.#set(clipboardRegister, taken)
  }

  /** Writes to a register, or adds to it when its name is a capital. Returns the name it is kept under. */
  #write(name: string, taken: RegisterText): string {
    const kept = keptName(name)
    const before = isAdded(name) ? this.#named?.get(kept) : undefined
    this.#set(kept, before === undefined ? taken : added(before, taken))
    return kept
  }

  #set(name: string, text: RegisterText): void {
    this.#named ??= new Map()
    this.#named.set(name, text)
  }
}
