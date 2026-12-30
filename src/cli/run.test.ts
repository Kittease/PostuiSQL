import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { ConnectionError, PgError, RefusedError } from "../core/errors.ts"
import { commands } from "./commands/index.ts"
import { type Command, globalFlags, rootFlags } from "./definition.ts"
import { CliError, exitCodes } from "./errors.ts"
import { OutputClosed } from "./io.ts"
import { textColumns } from "./rows.ts"
import { runInMemory } from "./testing.ts"

function failing(error: unknown): Command {
  return {
    name: "fail",
    summary: "Fail",
    run: async () => {
      throw error
    },
  }
}

const wide: Command = {
  name: "wide show",
  summary: "Print a wide row",
  arguments: [{ name: "text", optional: true, description: "The text to print" }],
  flags: [
    { name: "times", value: "n", integer: true, description: "How often" },
    { name: "param", value: "name=value", repeatable: true, description: "A parameter" },
  ],
  output: [{ name: "text", description: "The text" }],
  examples: [{ command: "postuisql wide show --times 2", stdout: "xx" }],
  run: async (context) => {
    const rows = context.rows(textColumns("text"))
    await rows.row([context.input.text("text") ?? "x".repeat(200)])
    await rows.end()
    await context.note(`interactive: ${context.interactive}`)
  },
}

describe("help", () => {
  test("of the program lists the commands, the flags and the exit codes", async () => {
    const { status, stdout, stderr } = await runInMemory(["--help"], { commands: [wide] })
    assert.equal(status, 0)
    assert.equal(stderr, "")
    assert.match(stdout, /wide show \[text\] {2}Print a wide row/)
    for (const flag of [...globalFlags, ...rootFlags]) {
      assert.ok(stdout.includes(`--${flag.name}`), flag.name)
    }
    for (const code of Object.values(exitCodes)) {
      assert.match(stdout, new RegExp(`^ {2}${code} {2}\\S`, "m"))
    }
  })

  test("of a command lists its arguments, every flag, its output and examples", async () => {
    const { status, stdout } = await runInMemory(["wide", "show", "--help"], { commands: [wide] })
    assert.equal(status, 0)
    assert.match(
      stdout,
      /postuisql wide show \[text\] \[--times <n>\] \[--param <name=value>\]\.\.\./,
    )
    for (const flag of [...globalFlags, ...(wide.flags ?? [])]) {
      assert.match(stdout, new RegExp(`--${flag.name}\\b.* {2}${flag.description.slice(0, 5)}`))
    }
    assert.match(stdout, /text {2}The text\n/)
    assert.match(stdout, /postuisql wide show --times 2/)
  })

  test("of a command tells which flags are required", async () => {
    const strict: Command = {
      name: "strict",
      summary: "Need a flag",
      flags: [{ name: "on", value: "profile", required: true, description: "The profile" }],
      run: async () => {},
    }
    const { stdout } = await runInMemory(["strict", "--help"], { commands: [strict] })
    assert.match(stdout, /postuisql strict --on <profile>\n/)
    assert.match(stdout, /--on <profile> {2}The profile\. Required\n/)
  })

  test("of a group lists its commands", async () => {
    const { status, stdout } = await runInMemory(["wide", "--help"], { commands: [wide] })
    assert.equal(status, 0)
    assert.match(stdout, /wide show \[text\] {2}Print a wide row/)
  })
})

describe("errors", () => {
  test("of the server and of the connection have their documented exit code", async () => {
    const pgError = (code: string) => new PgError({ severity: "ERROR", code, message: "No." })
    for (const [error, status] of [
      [new ConnectionError("password-missing", "No."), exitCodes.connection],
      [pgError("28P01"), exitCodes.connection],
      [pgError("42P01"), exitCodes.failure],
      [new RefusedError("No."), exitCodes.refused],
    ] as const) {
      const result = await runInMemory(["fail"], { commands: [failing(error)] })
      assert.deepEqual([result.status, result.stderr], [status, "error: No.\n"])
    }
  })

  test("go to stderr with the exit code of the error", async () => {
    for (const code of Object.values(exitCodes).filter((value) => value !== exitCodes.ok)) {
      const result = await runInMemory(["fail"], {
        commands: [failing(new CliError("It failed.", code))],
      })
      assert.deepEqual(result, {
        status: code,
        stdout: "",
        stderr: "error: It failed.\n",
        opened: [],
      })
    }
  })

  test("that nobody expected end with 1 and no stack", async () => {
    const { status, stderr } = await runInMemory(["fail"], {
      commands: [failing(new Error("Oops"))],
    })
    assert.equal(status, 1)
    assert.equal(stderr, "error: Oops\n")
  })

  test("about --project-dir end with 2", async () => {
    const { status, stderr } = await runInMemory(["commands"], {
      commands,
      servicesError: new Error("The project directory /work does not exist."),
    })
    assert.deepEqual([status, stderr], [2, "error: The project directory /work does not exist.\n"])
  })

  test("keep their lines and cannot drive the terminal", async () => {
    const { stderr } = await runInMemory(["fail"], {
      commands: [failing(new Error("one\ntwo \x1b]0;title\x07"))],
    })
    assert.equal(stderr, "error: one\ntwo \\x1b]0;title\\x07\n")
  })

  test("in the command line end with 2 and a suggestion", async () => {
    const command = await runInMemory(["comands"], { commands })
    assert.equal(command.status, 2)
    assert.equal(command.stdout, "")
    assert.match(command.stderr, /Did you mean "commands"\?/)
    const flag = await runInMemory(["commands", "--formt", "json"], { commands })
    assert.equal(flag.status, 2)
    assert.match(flag.stderr, /Did you mean --format\?/)
  })

  test("never show a password", async () => {
    for (const secret of [
      "postgres://me:hunter2@localhost/shop",
      "postgres://me:hunter2/@x@localhost/shop",
      "postgres://localhost/shop?user=me&password=hunter2&sslmode=require",
      "host=localhost password=hunter2 dbname=shop",
      "host=localhost password = 'my hunter2' dbname=shop",
    ]) {
      const { status, stderr } = await runInMemory(["commands", secret], { commands })
      assert.equal(status, 2)
      assert.match(stderr, /\*\*\*/)
      assert.doesNotMatch(stderr, /hunter2/)
    }
  })

  test("a reader that stops early is not an error", async () => {
    const { status, stderr } = await runInMemory(["commands"], {
      commands,
      write: async () => {
        throw new OutputClosed()
      },
    })
    assert.equal(status, 0)
    assert.equal(stderr, "")
  })

  test("a connection to the server that breaks is still an error", async () => {
    const error = Object.assign(new Error("write EPIPE"), { code: "EPIPE" })
    assert.equal((await runInMemory(["fail"], { commands: [failing(error)] })).status, 1)
  })
})

describe("terminal", () => {
  test("a table is cut to the width of the terminal, and only there", async () => {
    const terminal = await runInMemory(["wide", "show"], { commands: [wide], terminal: 80 })
    assert.match(terminal.stdout, /\nx{79}…\n$/)
    const pipe = await runInMemory(["wide", "show"], { commands: [wide] })
    assert.match(pipe.stdout, /\nx{200}\n$/)
  })

  test("colors need a terminal and can be turned off", async () => {
    async function colored(argv: string[], terminal?: number, env = {}) {
      const options = { commands: [wide], env, ...(terminal === undefined ? {} : { terminal }) }
      const { stdout, stderr } = await runInMemory(argv, options)
      return (stdout + stderr).includes("\x1b[")
    }
    for (const argv of [["wide", "show"], ["wdie"]]) {
      assert.equal(await colored(argv, 80), true)
      assert.equal(await colored(argv), false)
      assert.equal(await colored([...argv, "--no-color"], 80), false)
      assert.equal(await colored(argv, 80, { NO_COLOR: "1" }), false)
      assert.equal(await colored(argv, 80, { TERM: "dumb" }), false)
    }
  })

  test("nothing is interactive unless stdin and stdout are terminals", async () => {
    for (const [stdinTerminal, terminal, expected] of [
      [true, 80, true],
      [false, 80, false],
      [true, undefined, false],
    ] as const) {
      const options = { stdinTerminal, ...(terminal === undefined ? {} : { terminal }) }
      const command = await runInMemory(["wide", "show"], { commands: [wide], ...options })
      assert.match(command.stderr, new RegExp(`interactive: ${expected}`))
      const ui = await runInMemory(["shop"], { commands: [wide], ...options })
      assert.equal(ui.status, expected ? 0 : 2)
      assert.equal(ui.opened.length, expected ? 1 : 0)
      assert.match(ui.stderr, expected ? /^$/ : /needs a terminal/)
    }
  })

  test("the interface is refused where it could not be drawn", async () => {
    const options = { commands, terminal: 80, stdinTerminal: true, env: { TERM: "dumb" } }
    const { status, stderr, opened } = await runInMemory(["shop"], options)
    assert.equal(status, 2)
    assert.match(stderr, /TERM is dumb\. Set TERM to the name of your terminal/)
    assert.deepEqual(opened, [])
  })

  test("the interface receives the target, the theme and the global flags", async () => {
    const { opened } = await runInMemory(
      ["shop", "--project-dir", "/work", "--no-color", "--theme=light"],
      {
        commands,
        terminal: 80,
        stdinTerminal: true,
      },
    )
    assert.deepEqual(opened, [
      { target: "shop", demo: false, theme: "light", projectDir: "/work", color: false },
    ])
  })
})

describe("registered commands", () => {
  test("have definitions the parser can rely on", () => {
    const names = commands.map((command) => command.name)
    assert.equal(new Set(names).size, names.length)
    for (const command of commands) {
      const inputs = [
        ...globalFlags,
        ...rootFlags,
        ...(command.flags ?? []),
        ...(command.arguments ?? []),
      ].map((input) => input.name)
      assert.equal(new Set(inputs).size, inputs.length, `${command.name} repeats a name`)
      const optional = (command.arguments ?? []).map((argument) => argument.optional === true)
      assert.deepEqual(optional, optional.toSorted(), `${command.name}: required arguments first`)
    }
  })

  test("commands --format json lists every command with the documented keys", async () => {
    const { status, stdout } = await runInMemory(["commands", "--format", "json"], { commands })
    assert.equal(status, 0)
    const rows: Record<string, unknown>[] = JSON.parse(stdout)
    assert.deepEqual(
      rows.map((row) => row.command),
      commands.map((command) => command.name),
    )
    const documented = commands.find((command) => command.name === "commands")?.output
    for (const row of rows) {
      assert.deepEqual(
        Object.keys(row),
        documented?.map((key) => key.name),
      )
    }
  })
})
