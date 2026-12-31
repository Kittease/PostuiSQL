import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { themeNames } from "../core/index.ts"
import type { CommandDefinition } from "./definition.ts"
import { CliError } from "./errors.ts"
import { parse } from "./parse.ts"

const commands: CommandDefinition[] = [
  { name: "profiles list", summary: "List the profiles" },
  {
    name: "profiles show",
    summary: "Show a profile",
    arguments: [{ name: "name", description: "The profile" }],
  },
  {
    name: "query",
    summary: "Run SQL",
    arguments: [
      { name: "profile", description: "The profile" },
      { name: "sql", optional: true, description: "The SQL" },
    ],
    flags: [
      { name: "file", value: "path", description: "A file" },
      { name: "limit", value: "n", integer: true, description: "Most rows" },
      { name: "param", value: "name=value", repeatable: true, description: "A parameter" },
      { name: "write", description: "Allow writes" },
    ],
  },
  {
    name: "run",
    summary: "Run a saved query",
    arguments: [{ name: "name", description: "The query" }],
    flags: [{ name: "on", value: "profile", required: true, description: "The profile" }],
  },
]

function command(...argv: string[]) {
  const invocation = parse(argv, commands)
  assert.equal(invocation.kind, "command")
  assert.ok(invocation.kind === "command")
  return invocation
}

function refuses(argv: string[], message: RegExp) {
  assert.throws(
    () => parse(argv, commands),
    (error) => {
      assert.ok(error instanceof CliError)
      assert.equal(error.exitCode, 2)
      assert.match(error.message, message)
      return true
    },
  )
}

describe("commands", () => {
  test("reads arguments and flags in any order", () => {
    const { name, input, options } = command(
      ...["--format", "json", "query", "--limit=5", "shop", "--param", "a=1", "select 1"],
      ...["--param=b=2", "--write", "--no-color", "--project-dir", "/work"],
    )
    assert.equal(name, "query")
    assert.equal(input.required("profile"), "shop")
    assert.equal(input.text("sql"), "select 1")
    assert.equal(input.integer("limit"), 5)
    assert.deepEqual(input.list("param"), ["a=1", "b=2"])
    assert.equal(input.has("write"), true)
    assert.deepEqual(options, { format: "json", color: false, projectDir: "/work" })
  })

  test("reports what was not given", () => {
    const { input, options } = command("query", "shop")
    assert.equal(input.text("sql"), undefined)
    assert.equal(input.integer("limit"), undefined)
    assert.deepEqual(input.list("param"), [])
    assert.equal(input.has("write"), false)
    assert.deepEqual(options, { format: "table", color: true, projectDir: undefined })
  })

  test("the last value of a flag that is not repeatable wins", () => {
    assert.equal(command("query", "shop", "--limit", "1", "--limit", "2").input.integer("limit"), 2)
  })

  test("reads commands of several words", () => {
    assert.equal(command("profiles", "show", "shop").name, "profiles show")
  })

  test("accepts a dash, SQL comments and negative numbers as values", () => {
    assert.equal(command("query", "shop", "-").input.text("sql"), "-")
    assert.equal(command("query", "shop", "--file", "-").input.text("file"), "-")
    assert.equal(
      command("query", "shop", "-- note\nselect 1").input.text("sql"),
      "-- note\nselect 1",
    )
    assert.equal(command("query", "shop", "-1").input.text("sql"), "-1")
    assert.equal(command("query", "shop", "--", "--write").input.text("sql"), "--write")
  })

  test("asking for a value the command does not define is a programming error", () => {
    assert.throws(() => command("query", "shop").input.text("sq"), /does not define "sq"/)
    assert.throws(() => command("query", "shop").input.required("sql"), /does not require "sql"/)
  })
})

describe("mistakes", () => {
  test("an unknown command gets a suggestion", () => {
    refuses(["qurey"], /Unknown command "qurey"\. Did you mean "query"\?/)
    refuses(["qurey", "shop", "select 1"], /Did you mean "query"\?/)
    refuses(["profiles", "lst"], /Unknown command "profiles lst"\. Did you mean "profiles list"\?/)
    refuses(["frobnicate", "shop"], /Unknown command "frobnicate"\. Run postuisql --help/)
  })

  test("an unknown flag gets a suggestion", () => {
    refuses(["query", "shop", "--wirte"], /Unknown flag --wirte\. Did you mean --write\?/)
    refuses(["--versoin"], /Did you mean --version\?/)
    refuses(["query", "-x"], /Unknown flag -x\. Run postuisql query --help/)
    refuses(["query", "--version"], /Unknown flag --version/)
  })

  test("an unknown flag does not repeat its value", () => {
    refuses(["query", "--pasword=hunter2"], /^Unknown flag --pasword\. Run/)
  })

  test("wrong values are explained", () => {
    refuses(
      ["query", "--format", "jsn"],
      /must be table, json or csv, not "jsn"\. Did you mean json/,
    )
    refuses(["query", "--limit", "ten"], /--limit must be a whole number, not "ten"/)
    refuses(["query", "--limit", "-5"], /--limit must be a whole number/)
    refuses(["query", "--write=yes"], /--write does not take a value/)
    refuses(["query", "--file"], /--file needs a value: --file <path>/)
    refuses(["query", "--file", "--write"], /--file needs a value/)
  })

  test("a flag that is required must be given, except to read the help", () => {
    refuses(["run", "sales"], /^"run" needs --on <profile>\. Run postuisql run --help/)
    refuses(["run"], /needs <name>/)
    assert.equal(command("run", "sales", "--on=shop").input.required("on"), "shop")
    assert.equal(parse(["run", "--help"], commands).kind, "help")
  })

  test("missing and extra arguments are explained", () => {
    refuses(["query"], /"query" needs <profile>/)
    refuses(["query", "shop", "select", "1"], /Unexpected argument "1" after "query"/)
    refuses(["profiles"], /"profiles" needs a command: list or show/)
  })
})

describe("without a command", () => {
  test("opens the interface, on a profile or a URL when given", () => {
    const options = { format: "table", color: true, projectDir: undefined }
    const ui = { kind: "ui", demo: false, theme: undefined, options }
    assert.deepEqual(parse([], commands), { ...ui, target: undefined })
    assert.deepEqual(parse(["shop"], commands), { ...ui, target: "shop" })
    const url = "postgres://localhost/shop"
    assert.deepEqual(parse([url], commands), { ...ui, target: url })
  })

  test("--demo opens the interface on sample data, which leaves no place for a profile", () => {
    const invocation = parse(["--demo", "--no-color"], commands)
    assert.ok(invocation.kind === "ui")
    assert.equal(invocation.demo, true)
    assert.equal(invocation.options.color, false)
    refuses(["--demo", "shop"], /--demo opens sample data, not "shop"/)
    refuses(["query", "--demo"], /Unknown flag --demo/)
  })

  test("--theme chooses one of the built-in themes", () => {
    for (const theme of themeNames) {
      const invocation = parse(["--demo", "--theme", theme], commands)
      assert.ok(invocation.kind === "ui")
      assert.equal(invocation.theme, theme)
    }
    refuses(
      ["--theme", "ligth"],
      /--theme must be onedark_deep, onedark_light, catppuccin_latte, catppuccin_mocha, dracula, gruvbox_dark, gruvbox_light, nord, rose_pine, solarized_dark, solarized_light, tokyo_night, dark, light or terminal, not "ligth".*light\?/,
    )
    refuses(["query", "--theme", "light"], /Unknown flag --theme/)
  })

  test("-- opens a profile named like a command", () => {
    for (const name of ["query", "qurey"]) {
      const invocation = parse(["--", name], commands)
      assert.ok(invocation.kind === "ui")
      assert.equal(invocation.target, name)
    }
  })

  test("prints the help or the version", () => {
    assert.equal(parse(["--version"], commands).kind, "version")
    for (const [argv, topic] of [
      [["--help"], ""],
      [["-h"], ""],
      [["profiles", "--help"], "profiles"],
      [["query", "--help"], "query"],
      [["--help", "query"], "query"],
    ] as [string[], string][]) {
      const invocation = parse(argv, commands)
      assert.ok(invocation.kind === "help")
      assert.equal(invocation.topic, topic)
    }
  })
})
