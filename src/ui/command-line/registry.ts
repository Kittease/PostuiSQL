// The commands typed after `:`, and how a typed line names one of them.

/** How a command is described to the user. */
export interface CommandTexts {
  /** As `Command.argument`. Null when nothing can follow the name. */
  readonly argument: string | null
  readonly description: string
}

/** Something the user can do by typing its name after `:`. */
export interface Command {
  /** What is typed, without the colon: `theme`. It can end with `!`, as in `q!`. */
  readonly name: string
  /** Other names that run it. */
  readonly aliases?: readonly string[]
  /**
   * What follows the name, as the user reads it: `<name>` when it cannot be left out, `[name]` when
   * it can, `<fmt> [path]` for several. Without it, the command refuses anything after its name.
   */
  readonly argument?: string
  /** What it does, in a few words, for the help. */
  readonly description: string
  /**
   * What is shown in place of `argument` and `description` when the engine of the connection cannot
   * do all of it, or null. A line is still read with `argument`, so that `run` can say why it refuses
   * what is not offered.
   */
  readonly offered?: () => CommandTexts | null
  /**
   * Does it. `argument` is all that follows the name, without the spaces around it, or an empty
   * string. Work that waits for a service goes in `app.run`, and mistakes are for `notify`.
   */
  readonly run: (argument: string) => void
}

/** The commands of the app. */
export interface Commands {
  /** Adds a command. Throws, and adds nothing, when a name is taken or could not be typed. */
  register: (command: Command) => void
  /** Every command, in registration order. */
  all: () => readonly Command[]
  /** The command with that name or alias. */
  find: (name: string) => Command | undefined
  /**
   * The names that start with `prefix`, sorted. A command is there once: an alias is only given
   * when its name does not match.
   */
  matching: (prefix: string) => readonly string[]
}

/** Creates an empty registry. */
export function createCommands(): Commands {
  const commands: Command[] = []
  const names = new Map<string, Command>()
  return {
    register: (command) => {
      const added = namesOf(command)
      for (const [index, name] of added.entries()) {
        if (!/^[^\s:]+$/.test(name)) {
          throw new Error(`"${name}" cannot name a command. Use no space and no colon.`)
        }
        if (names.has(name) || added.indexOf(name) !== index) {
          throw new Error(`A command named "${name}" already exists. Choose another name.`)
        }
      }
      commands.push(command)
      for (const name of added) {
        names.set(name, command)
      }
    },
    all: () => commands,
    find: (name) => names.get(name),
    matching: (prefix) =>
      commands
        .flatMap((command) =>
          namesOf(command)
            .filter((name) => name.startsWith(prefix))
            .slice(0, 1),
        )
        .sort(),
  }
}

function namesOf({ name, aliases = [] }: Command): string[] {
  return [name, ...aliases]
}

/** What a command does on the connection there is, for the user to read. */
export function textsOf({ argument, description, offered }: Command): CommandTexts {
  return offered?.() ?? { argument: argument ?? null, description }
}

/** How a command is typed, for the user to read: `:q or :quit`, `:export <fmt> [path]`. */
export function usageOf(command: Command): string {
  const names = namesOf(command)
    .map((name) => `:${name}`)
    .join(" or ")
  const { argument } = textsOf(command)
  return argument === null ? names : `${names} ${argument}`
}

/** A typed line, cut after the name of the command. */
export interface TypedCommand {
  readonly name: string
  readonly argument: string
}

/** Reads a typed line. A colon typed again before the name is ignored, as in vim. */
export function parseCommand(line: string): TypedCommand {
  const text = line.replace(/^[\s:]+/, "").trimEnd()
  const space = text.search(/\s/)
  return space < 0
    ? { name: text, argument: "" }
    : { name: text.slice(0, space), argument: text.slice(space).trimStart() }
}

/** What was typed, without the quotes around it if any: a value of `config.toml` has some. */
export function unquoted(text: string): string {
  return /^(["']).*\1$/s.test(text) && text.length > 1 ? text.slice(1, -1) : text
}

/** What is wrong with the argument given to a command, or null. */
export function argumentProblem(command: Command, given: string): string | null {
  const { name, argument } = command
  if (argument === undefined) {
    return given === "" ? null : `:${name} takes nothing after it. Type :${name} alone.`
  }
  return given === "" && argument.startsWith("<")
    ? `:${name} needs more. Type :${name} ${argument}.`
    : null
}
