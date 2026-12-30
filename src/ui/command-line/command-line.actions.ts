// The keys of the command line. Those that only edit its text are the ones of every text field.
import { notify } from "../actions.ts"
import type { Action, Binding, Mode } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { closeLine, completeLine, eraseInLine, openLine, recallLine, takeLine } from "./line.ts"
import { argumentProblem, type Commands, parseCommand } from "./registry.ts"

/** After the messages, before the lists. */
export const order = 17

const typing: readonly Mode[] = ["command"]

function inLine(...keys: readonly string[]): Binding[] {
  return keys.map((sequence) => ({
    context: "component:command-line",
    keys: sequence,
    modes: typing,
  }))
}

/** Says that a line names no command, and which ones there are when they are few. */
function explainUnknown(name: string, only: Commands | null): string {
  if (only === null) {
    return `:${name} is not a command. Type :help to list them.`
  }
  const names = only.all().map((command) => `:${command.name}`)
  return `:${name} does not work here. Type ${names.join(" or ")}.`
}

/**
 * Runs a line as typed after the colon. Says so when it is not a command.
 *
 * @param only the commands that can be typed, or null for those of the app.
 */
export function runCommand(app: App, line: string, only: Commands | null = null): void {
  const { state } = app
  const commands = only ?? app.commands
  const { name, argument } = parseCommand(line)
  if (name === "") {
    return
  }
  const command = commands.find(name)
  if (command === undefined) {
    notify(state, explainUnknown(name, only), "error")
    return
  }
  const problem = argumentProblem(command, argument)
  if (problem === null) {
    command.run(argument)
  } else {
    notify(state, problem, "error")
  }
}

/** The key that opens the command line, and those that work while a command is typed. */
export function commandLineActions(app: App): readonly Action[] {
  const { commandLine } = app.state
  const complete = (step: number) => {
    if (commandLine.typed !== null) {
      completeLine(commandLine.typed, commandLine.typed.commands ?? app.commands, step)
    }
  }
  return [
    {
      id: "command.open",
      description: "type a command",
      bindings: [{ context: "global", keys: ":", modes: ["normal", "visual"] }],
      run: () => openLine(commandLine),
    },
    {
      id: "command.run",
      description: "run the command",
      bindings: inLine("enter"),
      // The line is closed first: the command can open a dialog or the help.
      run: () => {
        const only = commandLine.typed?.commands ?? null
        runCommand(app, takeLine(commandLine), only)
      },
    },
    {
      id: "command.cancel",
      description: "leave the command line",
      bindings: inLine("escape", "ctrl+c"),
      run: () => closeLine(commandLine),
    },
    {
      id: "command.complete",
      description: "complete the name, then show the next one",
      bindings: inLine("tab"),
      run: () => complete(1),
    },
    {
      id: "command.complete-back",
      description: "complete the name with the one before",
      bindings: inLine("shift+tab"),
      run: () => complete(-1),
    },
    {
      id: "command.older",
      description: "recall the command run before",
      bindings: inLine("up", "ctrl+p"),
      run: () => recallLine(commandLine, -1),
    },
    {
      id: "command.newer",
      description: "recall the command run after",
      bindings: inLine("down", "ctrl+n"),
      run: () => recallLine(commandLine, 1),
    },
    {
      id: "command.erase",
      description: "erase a character, or leave an empty line",
      bindings: inLine("backspace"),
      run: () => eraseInLine(commandLine),
    },
  ]
}
