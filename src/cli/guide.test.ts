import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { commands } from "./commands/index.ts"
import { type CommandDefinition, globalFlags, rootFlags } from "./definition.ts"
import { exitCodes } from "./errors.ts"
import { guideDocument } from "./guide.ts"
import { argumentTerm, usage } from "./help.ts"
import { runInMemory } from "./testing.ts"

const guide = guideDocument(commands)
/** The commands that the guide describes, and those whose `--help` does. */
const described = commands.filter((command) => command.brief !== true)
const brief = commands.filter((command) => command.brief === true)

/** The text below a heading, up to the next one of the same level. */
function section(document: string, heading: string): string {
  const level = heading.split(" ")[0] ?? ""
  const found = document.split(`\n${heading}\n`)
  assert.equal(found.length, 2, `"${heading}" must be there once`)
  return found[1]?.split(`\n${level} `)[0] ?? ""
}

describe("the guide", () => {
  test("has every command with its arguments, flags, keys and an example", () => {
    for (const command of described) {
      const { name, summary, flags = [], examples = [] } = command
      const text = section(guide, `### ${name}`)
      assert.ok(text.includes(summary), name)
      assert.ok(text.includes(`\`${usage(command)}\``), name)
      for (const argument of command.arguments ?? []) {
        assert.ok(text.includes(`\n- \`${argumentTerm(argument)}\`: ${argument.description}`), name)
      }
      for (const flag of flags) {
        const value = flag.value === undefined ? "" : ` <${flag.value}>`
        const line = `\n- \`--${flag.name}${value}\`: ${flag.description}`
        assert.ok(text.includes(line), `${name} --${flag.name}`)
      }
      assert.ok(examples.length > 0, `${name} needs an example`)
      for (const example of examples) {
        assert.ok(text.includes(`\n$ ${example.command}\n`), example.command)
      }
    }
  })

  test("has the keys of every command, there or in the command it refers to", () => {
    for (const { name, output = [] } of described) {
      const text = section(guide, `### ${name}`)
      const other = /those of `(.*)`, then:/.exec(text)?.[1]
      const keys = other === undefined ? text : text + section(guide, `### ${other}`)
      for (const key of output) {
        assert.ok(keys.includes(`\n- \`${key.name}\`: ${key.description}`), `${name} ${key.name}`)
      }
    }
  })

  test("has a brief command on one line, and its --help has the rest", async () => {
    for (const command of brief) {
      const { name, summary, flags = [], output = [], examples = [] } = command
      const text = section(guide, `### ${name}`)
      assert.equal(text.trim().split("\n").length, 1, name)
      assert.ok(text.includes(summary), name)
      assert.ok(text.includes(`\`${usage(command)}\``), name)
      assert.ok(text.includes(`\`postuisql ${name} --help\``), name)
      assert.ok(output.length > 0, `${name} needs its keys`)
      assert.ok(examples.length > 0, `${name} needs an example`)
      const { stdout } = await runInMemory([...name.split(" "), "--help"], { commands })
      for (const { name: key, description } of output) {
        assert.ok(text.includes(`\`${key}\``), `${name} ${key}`)
        assert.match(stdout, new RegExp(`^  ${key} +\\S`, "m"))
        assert.ok(stdout.includes(description), `${name} ${key}`)
      }
      for (const flag of flags) {
        // Only the usage tells what the flag accepts.
        for (const choice of flag.choices ?? []) {
          assert.ok(text.includes(choice), `${name} --${flag.name} ${choice}`)
        }
        assert.ok(stdout.includes(flag.description), `${name} --${flag.name}`)
      }
      for (const example of examples) {
        assert.ok(stdout.includes(`\n  ${example.command}\n`), example.command)
      }
    }
  })

  test("has the flags of every command, those of the interface, and the exit codes", () => {
    const flags = section(guide, "## Flags")
    for (const { name, description } of [...globalFlags, ...rootFlags]) {
      assert.match(flags, new RegExp(`^- \`.*--${name}\\b.*\`: `, "m"))
      assert.ok(flags.includes(description), name)
    }
    const codes = section(guide, "## Exit codes")
    for (const code of Object.values(exitCodes)) {
      assert.ok(codes.includes(`\n- \`${code}\`: `), String(code))
      assert.ok(code === exitCodes.ok || codes.includes(`\n[exit code] ${code}\n`), String(code))
    }
  })

  test("fits in 400 lines", () => {
    const lines = guide.trimEnd().split("\n").length
    assert.ok(lines <= 400, `The guide has ${lines} lines`)
  })

  test("refers to the previous command only when it has the same keys", () => {
    const command = (name: string, ...keys: string[]): CommandDefinition => ({
      name,
      summary: name,
      output: keys.map((key) => ({ name: key, description: `The ${key}` })),
    })
    const document = guideDocument([command("a", "x"), command("b", "x", "y"), command("c", "y")])
    assert.match(section(document, "### b"), /those of `a`, then:\n- `y`: The y\.\n$/)
    assert.match(section(document, "### c"), /Keys of a row:\n- `y`: The y\.\n$/)
  })

  test("never refers to a brief command, whose keys are not described", () => {
    const command = (name: string, isBrief: boolean, ...keys: string[]): CommandDefinition => ({
      name,
      summary: name,
      output: keys.map((key) => ({ name: key, description: `The ${key}` })),
      brief: isBrief,
    })
    const document = guideDocument([
      command("a", false, "x"),
      command("b", true, "x", "y"),
      command("c", false, "x", "y", "z"),
    ])
    assert.match(
      section(document, "### b"),
      /^\nb\. Usage: `postuisql b`\. Keys of a row: `x`, `y`\. /,
    )
    assert.match(
      section(document, "### c"),
      /those of `a`, then:\n- `y`: The y\.\n- `z`: The z\.\n$/,
    )
  })
})

describe("agent-guide", () => {
  test("prints the guide as it is", async () => {
    const { status, stdout, stderr } = await runInMemory(["agent-guide"], { commands })
    assert.deepEqual([status, stdout, stderr], [0, guide, ""])
  })

  test("has the documented key in JSON", async () => {
    const { stdout } = await runInMemory(["agent-guide", "--format=json"], { commands })
    assert.deepEqual(JSON.parse(stdout), [{ guide }])
  })
})
