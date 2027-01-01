// What `postuisql schema sizes` must print on the seed of every engine, as a table, in JSON and in CSV.
// Each engine calls `checkSizesCommand` from its `checks.int.test.ts`, which also runs as a native
// executable. An error of the server is tested on fakes, beside the command.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { sizesCommands } from "../../src/cli/commands/sizes.commands.ts"
import { runCli } from "../../src/cli/run.ts"
import type { ConnectionTarget } from "../../src/core/connection.ts"
import { createFakeServices } from "../../src/core/fakes/index.ts"
import { profileOf, targetOnDatabase } from "../../src/core/profile.ts"
import { CsvParser } from "../../src/io/csv.ts"
import { same } from "../helpers/connection.ts"
import { type EngineUnderTest, targetWith } from "./checks.ts"

const keys = [
  "schema",
  "name",
  "table",
  "data_bytes",
  "index_bytes",
  "total_bytes",
  "estimated_rows",
]

/** A row of the JSON. */
type SizeRow = Readonly<Record<string, string | number | null>>

interface Printed {
  readonly status: number
  readonly stdout: string
  readonly stderr: string
}

/** Runs the command in a pipe, on the saved profile `seed`. */
async function run(
  { engine, driver, database }: EngineUnderTest,
  args: readonly string[],
  change: (target: ConnectionTarget) => ConnectionTarget = (target) => target,
): Promise<Printed> {
  const { target, password } = engine.profile.readUrl(database.url)
  const { config, secrets, catalog, clock, files } = createFakeServices()
  config.profiles.items = [profileOf({ scope: "repo", name: "seed" }, change(target))]
  secrets.fallback =
    password === null ? null : { password: password.reveal(), source: "environment" }
  let stdout = ""
  let stderr = ""
  const status = await runCli(["schema", "sizes", ...args], {
    commands: sizesCommands,
    services: () => ({
      config,
      secrets,
      // A busy server can take longer than the time it has otherwise.
      connections: {
        connect: (to, given) => driver.connections.connect(to, given, { timeoutMs: 60_000 }),
      },
      catalog,
      clock,
      files,
    }),
    io: {
      stdout: {
        write: async (text) => {
          stdout += text
        },
        terminal: false,
        columns: undefined,
      },
      stderr: {
        write: async (text) => {
          stderr += text
        },
        terminal: false,
        columns: undefined,
      },
      stdinTerminal: false,
      readStdin: async () => "",
      env: {},
    },
    openUi: async () => {
      assert.fail("a command opens no interface")
    },
  })
  return { status, stdout, stderr }
}

/** The rows that a command line prints in JSON, whose keys are always the same. */
async function rowsOf(subject: EngineUnderTest, ...args: string[]): Promise<readonly SizeRow[]> {
  const { status, stdout, stderr } = await run(subject, ["seed", ...args, "--format=json"])
  same([status, stderr], [0, ""])
  const rows: readonly SizeRow[] = JSON.parse(stdout)
  assert.ok(rows.length > 0)
  for (const row of rows) {
    same(Object.keys(row), keys)
  }
  return rows
}

function bytes(row: SizeRow, key: string): number {
  const value = row[key]
  assert.ok(typeof value === "number", `${key} of ${row.name} is ${value}`)
  return value
}

/**
 * Declares the tests of `schema sizes`. Call it once, after `checkEngine`.
 *
 * @param name the end of the name of the database that holds the events.
 */
export function checkSizesCommand(subject: EngineUnderTest, name: string): void {
  const { schema, events } = subject

  describe("postuisql schema sizes", () => {
    test("lists the tables, the largest first", async () => {
      const rows = await rowsOf(subject)
      // The server also has the databases of the other tests.
      const own = rows.filter((row) => row.schema === schema || row.schema === events.schema)
      const [largest] = own
      assert.ok(largest !== undefined)
      same([largest.schema, largest.name, largest.table], [events.schema, events.name, null])
      assert.ok(bytes(largest, "data_bytes") > 50_000_000)
      for (const row of own) {
        const parts = bytes(row, "data_bytes") + bytes(row, "index_bytes")
        assert.equal(bytes(row, "total_bytes"), parts, String(row.name))
      }
      assert.ok(own.some((row) => row.name === "Odd Names"))
    })

    test("lists the indexes with their table, and only their whole size", async () => {
      const rows = await rowsOf(subject, "--of", "indexes")
      const index = rows.find(
        (row) => row.schema === events.schema && row.name === "events_happened_at_idx",
      )
      assert.ok(index !== undefined)
      same(
        [index.table, index.data_bytes, index.index_bytes, index.estimated_rows],
        [events.name, null, null, null],
      )
      assert.ok(bytes(index, "total_bytes") > 1_000_000)
    })

    test("lists the databases, which have no schema", async () => {
      const rows = await rowsOf(subject, "--of=databases")
      const database = rows.find((row) => String(row.name).endsWith(name))
      assert.ok(database !== undefined, `${name} is not listed`)
      same([database.schema, database.table, database.estimated_rows], [null, null, null])
      assert.ok(bytes(database, "total_bytes") > 50_000_000)
    })

    for (const listed of ["tables", "indexes", "databases"]) {
      test(`prints the ${listed} in CSV and as a table`, async () => {
        const csv = await run(subject, ["seed", "--of", listed, "--format", "csv"])
        same([csv.status, csv.stderr], [0, ""])
        const parser = new CsvParser()
        const [names, ...lines] = [...parser.push(csv.stdout), ...parser.end()]
        assert.equal(names?.join(","), keys.join(","))
        assert.ok(lines.length > 0)
        const table = await run(subject, ["seed", "--of", listed])
        same([table.status, table.stderr], [0, ""])
        assert.match(
          table.stdout,
          /^schema +name +table +data_bytes +index_bytes +total_bytes +estimated_rows *\n/,
        )
      })
    }

    test("works on a read-only profile", async () => {
      const { status, stderr } = await run(subject, ["seed"], (target) => targetWith(target, true))
      same([status, stderr], [0, ""])
    })

    test("ends with 2 for anything else to list, and with 3 without a connection", async () => {
      const wrong = await run(subject, ["seed", "--of", "views"])
      same([wrong.status, wrong.stdout], [2, ""])
      assert.match(wrong.stderr, /--of must be tables, indexes or databases, not "views"/)
      const lost = await run(subject, ["seed"], (target) =>
        targetOnDatabase(target, `${target.database}_missing`),
      )
      same([lost.status, lost.stdout], [3, ""])
      assert.match(lost.stderr, /^error: /)
    })
  })
}
