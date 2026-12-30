import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { argumentProblem, type Command, createCommands, parseCommand, usageOf } from "./registry.ts"

function command(name: string, aliases: readonly string[] = [], argument?: string): Command {
  const run = () => {}
  const description = `do ${name}`
  return argument === undefined
    ? { name, aliases, description, run }
    : { name, aliases, argument, description, run }
}

test("a line is cut after the name of the command", () => {
  for (const [line, name, argument] of [
    ["", "", ""],
    ["  ", "", ""],
    ["q!", "q!", ""],
    [" theme   dark ", "theme", "dark"],
    ["::q", "q", ""],
    ["where note = 'a  b: c'", "where", "note = 'a  b: c'"],
    ["export csv ./a b.csv", "export", "csv ./a b.csv"],
  ] as const) {
    assert.deepEqual(parseCommand(line), { name, argument }, line)
  }
})

describe("the registry", () => {
  test("finds a command by its name and its aliases", () => {
    const commands = createCommands()
    commands.register(command("quit", ["q", "exit"]))
    for (const name of ["quit", "q", "exit"]) {
      assert.equal(commands.find(name)?.name, "quit")
    }
    assert.equal(commands.find("Q"), undefined)
    assert.equal(commands.find("constructor"), undefined)
  })

  test("refuses a name that is taken or cannot be typed, and adds nothing", () => {
    const commands = createCommands()
    commands.register(command("quit", ["q"]))
    for (const [name, aliases, reason] of [
      ["q", [], /"q" already exists/],
      ["quit", [], /"quit" already exists/],
      ["other", ["quit"], /"quit" already exists/],
      ["twice", ["twice"], /"twice" already exists/],
      ["", [], /cannot name a command/],
      ["two words", [], /cannot name a command/],
      ["fine", [":x"], /cannot name a command/],
    ] as const) {
      assert.throws(() => commands.register(command(name, aliases)), reason)
    }
    assert.deepEqual(
      commands.all().map(({ name }) => name),
      ["quit"],
    )
    assert.equal(commands.find("other"), undefined)
  })

  test("gives each command that matches once, sorted, by its name first", () => {
    const commands = createCommands()
    for (const added of [command("w"), command("explain"), command("q", ["exit", "quit"])]) {
      commands.register(added)
    }
    assert.deepEqual(commands.matching(""), ["explain", "q", "w"])
    assert.deepEqual(commands.matching("ex"), ["exit", "explain"])
    assert.deepEqual(commands.matching("q"), ["q"])
    assert.deepEqual(commands.matching("z"), [])
  })
})

test("the usage has every name and the argument", () => {
  assert.equal(usageOf(command("q", ["quit"])), ":q or :quit")
  assert.equal(usageOf(command("export", [], "<fmt> [path]")), ":export <fmt> [path]")
})

test("the argument hint tells what can follow the name", () => {
  const none = command("q")
  const required = command("theme", [], "<name>")
  const optional = command("db", [], "[name]")
  assert.equal(argumentProblem(none, ""), null)
  assert.equal(argumentProblem(none, "x"), ":q takes nothing after it. Type :q alone.")
  assert.equal(argumentProblem(required, "dark"), null)
  assert.equal(argumentProblem(required, ""), ":theme needs more. Type :theme <name>.")
  assert.equal(argumentProblem(optional, "shop"), null)
  assert.equal(argumentProblem(optional, ""), null)
})
