// The boundary of the engines, in docs/spec.md: what serves every engine asks what differs, and never
// knows which engine it is. And that of the shell: nothing else knows which connection is on the
// screen. And how a test measures memory.
import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { join, posix, sep } from "node:path"
import { after, describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { createTypeRegistry } from "../src/engines/postgresql/types.ts"
import { BoundaryReader, isTestFile, sharedFolders } from "./helpers/boundary.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const types = createTypeRegistry()
const builtins = Array.from({ length: 10_000 }, (_, oid) => oid).filter(
  (oid) => !types.codec(oid).typeName.startsWith("type "),
)
const reader = new BoundaryReader(new Set(builtins))
after(() => reader.close())

const files = globSync(
  sharedFolders.map((folder) => `${folder}/**/*.ts`),
  { cwd: root },
)
  .map((file) => file.split(sep).join("/"))
  .toSorted()
const readSource = (path: string) => readFileSync(join(root, path), "utf8")

/**
 * Where an engine can be named: in the help and the guide of the command line, which say the same for
 * every connection. Add a phrase only for a text like those, never to choose what the program does.
 */
const documentation: ReadonlyMap<string, readonly string[]> = new Map([
  [
    "src/cli/help.ts",
    ["PostuiSQL is a PostgreSQL client", "It opens MySQL, MariaDB and SQLite too."],
  ],
  [
    "src/cli/guide.ts",
    [
      "How to work with PostgreSQL databases",
      "such as `pg_terminate_backend`",
      "in `PGPASSWORD`, then in the pgpass file",
      "PGPASSWORD=wrong postuisql",
      "The password came from PGPASSWORD.",
      "**SQLite file**",
      "says `sqlite` in `engine`",
      "Write the SQL of SQLite",
      "**MySQL or MariaDB server**",
      "says `mysql` or `mariadb` in `engine`",
      "then in `MYSQL_PWD`",
      "in MySQL, `RETURNING`",
    ],
  ],
  [
    "src/cli/commands/profiles.commands.ts",
    // What the examples print.
    [
      "as for libpq",
      "prefer   false      postgresql",
      "prefer   true       postgresql",
      '"engine":"postgresql"',
    ],
  ],
  ["src/cli/commands/schema.commands.ts", ["The schemas of PostgreSQL are only listed"]],
])

test("what serves every engine knows none of them", () => {
  const sources = files.filter((file) => !isTestFile(file))
  for (const folder of sharedFolders) {
    assert.ok(sources.filter((file) => file.startsWith(`${folder}/`)).length > 5, folder)
  }
  const found = sources.flatMap((file) =>
    reader.read(file, readSource(file), documentation.get(file)),
  )
  assert.deepEqual(found, [])
})

test("every phrase that can name an engine is still written", () => {
  for (const [file, phrases] of documentation) {
    const source = readSource(file)
    for (const phrase of phrases) {
      const others = phrases.filter((one) => one !== phrase)
      assert.notDeepEqual(reader.read(file, source, others), [], `${file}: ${phrase}`)
    }
  }
})

test("a test of the interface, the command line or a writer takes the types of the engine", () => {
  const tests = files.filter((file) => isTestFile(file) && /^src\/(?:ui|cli|io)\//.test(file))
  assert.ok(tests.length > 50)
  assert.deepEqual(
    tests.filter((file) => /"(?:\.\.\/)+pg\//.test(readSource(file))),
    [],
  )
})

/** What alone knows which connection is on the screen, and the only file that may import it. */
const shell = "src/ui/shell.ts"
const shellOwner = "src/ui/app.ts"

/** Whether a file has the path of the shell, in any form of import. */
function importsShell(path: string, code: string): boolean {
  return [...code.matchAll(/["'`](\.\.?\/[^"'`\n]+)["'`]/g)].some(
    ([, target = ""]) => posix.join(posix.dirname(path), target) === shell,
  )
}

describe("which connection is on the screen", () => {
  test("only the file that creates the app can ask", () => {
    const sources = globSync("src/**/*.ts", { cwd: root }).map((file) => file.split(sep).join("/"))
    assert.deepEqual(
      sources.filter((file) => importsShell(file, readSource(file))),
      [shellOwner],
    )
  })

  test("the rule refuses an import of the shell, in every form and from any folder", () => {
    for (const [path, code] of [
      ["src/ui/workspace.ts", 'import { createShell } from "./shell.ts"'],
      ["src/ui/run/run.ts", 'import type { Shell } from "../shell.ts"'],
      ["src/ui/run/run.test.ts", 'import {\n  createShell,\n} from "../../ui/shell.ts"'],
      ["src/main.ts", 'import "./ui/shell.ts"'],
      ["src/cli/a.ts", 'export * from "../ui/shell.ts"'],
      ["src/core/a.ts", "const shell = await import('../ui/shell.ts')"],
      ["src/core/a.ts", "const shell = await import(`../ui/shell.ts`)"],
      ["src/db/a.ts", 'type Shell = import("../ui/shell.ts").Shell'],
    ] as const) {
      assert.ok(importsShell(path, code), code)
    }
  })

  test("the rule accepts the other files, and those with the same name elsewhere", () => {
    for (const [path, code] of [
      ["src/ui/run/run.ts", 'import type { App } from "../panel.ts"'],
      ["src/ui/session.ts", 'import { createWorkspace } from "./workspace.ts"'],
      ["src/cli/a.ts", 'import { a } from "./shell.ts"'],
      ["src/ui/a.ts", "// The shell is in src/ui/shell.ts."],
    ] as const) {
      assert.ok(!importsShell(path, code), code)
    }
  })
})

/** The files that give `everyWorkspace` to the others. */
const workspaceFiles = ["panel.ts", "workspace.ts", "shell.ts", "app.ts"].map(
  (name) => `src/ui/${name}`,
)

/**
 * The folders that may call `App.everyWorkspace`, each for what is about all the connections. Add one
 * only for such a thing: whoever calls it can change a connection that the user does not see.
 */
const everyWorkspaceFolders: readonly string[] = [
  // The file of a snippet that changed on the disk, which several connections can have open.
  "src/ui/queries/",
  // Quitting, which asks in each connection that would lose something.
  "src/ui/quit/",
  // Closing the connection of a row, which can be behind.
  "src/ui/connections/",
  // A profile that is renamed while it is open behind.
  "src/ui/profiles/",
]

/** Whether a file reaches the app of every connection without being one of those that may. */
function reachesEveryConnection(path: string, code: string): boolean {
  return (
    !isTestFile(path) &&
    !workspaceFiles.includes(path) &&
    !everyWorkspaceFolders.some((folder) => path.startsWith(folder)) &&
    /\beveryWorkspace\b/.test(code)
  )
}

describe("the other connections", () => {
  test("only the folders of the list can reach them", () => {
    const sources = globSync("src/**/*.ts", { cwd: root }).map((file) => file.split(sep).join("/"))
    assert.deepEqual(
      sources.filter((file) => reachesEveryConnection(file, readSource(file))),
      [],
    )
  })

  test("every folder of the list still does", () => {
    for (const folder of everyWorkspaceFolders) {
      const callers = files.filter(
        (file) => file.startsWith(folder) && /\beveryWorkspace\(/.test(readSource(file)),
      )
      assert.notDeepEqual(callers, [], folder)
    }
  })

  test("the rule refuses a call from elsewhere, and accepts those of the list", () => {
    const call = "app.everyWorkspace(({ state }) => closeReport(state))"
    for (const path of ["src/ui/run/run.ts", "src/ui/session.ts", "src/ui/queries.ts"]) {
      assert.ok(reachesEveryConnection(path, call), path)
      assert.ok(reachesEveryConnection(path, "const { everyWorkspace } = app"), path)
      assert.ok(!reachesEveryConnection(path, "app.isShown()"), path)
    }
    for (const path of ["src/ui/queries/files.ts", "src/ui/shell.ts", "src/ui/run/run.test.ts"]) {
      assert.ok(!reachesEveryConnection(path, call), path)
    }
  })
})

/** The files that may measure memory in another way than with `usedMemory`, and why. */
const memoryReaders: ReadonlyMap<string, string> = new Map([
  ["test/helpers/memory.ts", "It is where `usedMemory` is."],
  [
    "src/engines/sqlite/datasource.test.ts",
    "It asks the system about the process of SQLite, which a test cannot make free its memory.",
  ],
  [
    "test/export.int.test.ts",
    "It is a test of v0.1.0, which `npm run guard:tests` keeps as it was. It frees memory first too.",
  ],
  ["test/boundary.test.ts", "It has the examples of the rule."],
])

/** Whether code, and not only a comment, measures the memory of a process by itself. */
function readsMemory(code: string): boolean {
  return code
    .split("\n")
    .some((line) => !/^\s*(?:\/\/|\/?\*)/.test(line) && /\b(?:memoryUsage|rss)\b/.test(line))
}

describe("the memory that a test limits", () => {
  test("is read with usedMemory, since rss also has what Node did not free yet", () => {
    const tests = globSync(["src/**/*.ts", "test/**/*.ts"], { cwd: root })
      .map((file) => file.split(sep).join("/"))
      .filter((file) => file.startsWith("test/") || isTestFile(file))
    assert.ok(tests.length > 100)
    assert.deepEqual(
      tests.filter((file) => readsMemory(readSource(file))).toSorted(),
      [...memoryReaders.keys()].toSorted(),
    )
  })

  test("the rule refuses each way to read it", () => {
    for (const code of [
      "const before = process.memoryUsage().rss",
      "const before = process.memoryUsage.rss()",
      "const { rss } = process.memoryUsage()",
      "const { rss: before } = usage",
      "const usage = process.memoryUsage()",
      'import { memoryUsage } from "node:process"',
      'spawnSync("ps", ["-o", "rss=", "-p", pid])',
    ]) {
      assert.ok(readsMemory(code), code)
    }
  })

  test("the rule accepts usedMemory, and a comment about the rest", () => {
    for (const code of [
      "const before = usedMemory()",
      "  // Not `rss`, which is too much.",
      "/**\n * Unlike `process.memoryUsage()`.\n */",
    ]) {
      assert.ok(!readsMemory(code), code)
    }
  })
})

/** The problems of a line of code in a file of the interface, without where it is. */
function problemsOf(code: string, path = "src/ui/run/run.ts"): string[] {
  return reader.read(path, code).map((problem) => problem.replace(/^\S+ /, "").replace(/: .*$/, ""))
}

describe("the rule refuses", () => {
  test("an import of the client or of an engine, in every form", () => {
    for (const [code, path, target] of [
      ['import { PgError } from "../../pg/session.ts"', "src/ui/run/run.ts", "src/pg/session.ts"],
      ['import type { A } from "../pg/types/index.ts"', "src/cli/a.ts", "src/pg/types/index.ts"],
      ['export * from "../pg/values.ts"', "src/io/a.ts", "src/pg/values.ts"],
      ['await import("../pg/socket.ts")', "src/db/a.ts", "src/pg/socket.ts"],
      [
        'import {\n  ddl,\n} from "../engines/postgresql/ddl.ts"',
        "src/db/a.ts",
        "src/engines/postgresql/ddl.ts",
      ],
      ['import { a } from "../engines/sqlite/a.ts"', "src/sql/a.ts", "src/engines/sqlite/a.ts"],
      ['type A = import("../engines/drivers.ts").A', "src/cli/a.ts", "src/engines/drivers.ts"],
      [
        'import { engines } from "../generated/engines.ts"',
        "src/ui/a.ts",
        "src/generated/engines.ts",
      ],
      // These receive their engine as an argument.
      ['import { engineOf } from "../engines/index.ts"', "src/db/a.ts", "src/engines/index.ts"],
    ] as const) {
      assert.deepEqual(problemsOf(code, path), [`imports ${target}`], code)
    }
  })

  test("an import of what is made for the tests, which are about PostgreSQL", () => {
    assert.deepEqual(problemsOf('import { a } from "../filter/testing.ts"'), [
      "imports src/ui/filter/testing.ts, which is for the tests",
    ])
    assert.deepEqual(problemsOf('import { a } from "../../core/fakes/index.ts"'), [
      "imports src/core/fakes/index.ts, which is for the tests",
    ])
  })

  test("the name of an engine, and of what only PostgreSQL has", () => {
    for (const [code, name] of [
      ['notify("PostgreSQL cannot sort this.")', "PostgreSQL"],
      ['if (engine.id === "postgresql") {}', "postgresql"],
      [`const a = \`\${name} of Postgres \${version}\``, "Postgres"],
      ["const isMysql = true", "Mysql"],
      ['const a = ["SQLite"]', "SQLite"],
      ["/^mariadb:/.test(url)", "mariadb"],
      ['const a = { pgpass: "a file" }', "pgpass"],
      ['const a = "Set PGPASSWORD."', "PGPASSWORD"],
      ['schema === "pg_catalog"', "pg_catalog"],
    ] as const) {
      assert.deepEqual(problemsOf(code), [`names ${name}`], code)
    }
  })

  test("a SQLSTATE, and any other choice made from the code of an error", () => {
    assert.deepEqual(problemsOf('const a = "42703"'), ["has a SQLSTATE"])
    assert.deepEqual(problemsOf("const a = '25P02'"), ["has a SQLSTATE"])
    for (const code of [
      'error.code.startsWith("22")',
      'error.code?.slice(0, 2) === "22"',
      "error.code === 1045",
      'error.code !== "ER_DUP_ENTRY"',
      "switch (error.code) {}",
      "duplicates.has(error.code)",
      "/^08/.test(error.code)",
      "const { code } = error",
      "const { code: state } = error",
    ]) {
      assert.deepEqual(problemsOf(code), ["reads the code of an error"], code)
    }
  })

  test("the number of a type, alone or in a list", () => {
    for (const code of [
      "const texts = new Set([25, 19])",
      "const texts: ReadonlySet<number> = new Set<number>([\n  25,\n])",
      'const names = new Map([[25, "text"]])',
      "const padded = 1042",
      "field.typeOid === 16",
      "25 !== typeOid",
      "const column = { name, typeOid: 25 }",
      "const textOid = 25",
      "switch (typeOid) { case 20: case 21: break }",
      "types.codec(25)",
      "[20, 21, 23].includes(typeOid)",
    ]) {
      assert.deepEqual(problemsOf(code), ["knows the number of a type"], code)
    }
  })

  test("with the file and the line", () => {
    assert.deepEqual(reader.read("src/ui/a.ts", 'const a = 1\n\nconst b = "42703"\n'), [
      'src/ui/a.ts:3 has a SQLSTATE: "42703"',
    ])
  })
})

test("the rule accepts what depends on no engine", () => {
  for (const code of [
    "// PostgreSQL reads `Orders` as `orders`, and fails with 42P01.",
    'import { engineOf, typesOf } from "../../engines/index.ts"',
    'import { type Dialect, quoteIdentifier } from "../../core/index.ts"',
    "notify(`" + "$" + "{engine.name} cannot sort this.`)",
    'const title = "PostuiSQL"',
    'const key = "PgUp"',
    'error.problem === "read-only"',
    'const shown = ["code", error.code]',
    'error.code === "EPIPE"',
    "tableOid !== 0",
    "const type = field?.typeOid ?? 0",
    "for (const [code, meaning] of meanings) {}",
    "const widths = [20, 25, 1000]",
    "types.codec(field.typeOid)",
  ]) {
    assert.deepEqual(problemsOf(code), [], code)
  }
})
