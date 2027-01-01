import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { dirname, resolve, sep } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const core = fileURLToPath(new URL(".", import.meta.url))

/** Matches the target of every form of import and re-export, on one line or several. */
const imports =
  /^(?:import\s+|import\s.*\sfrom\s+|export\s.*\sfrom\s+|\}\s*from\s+)"(.+?)"|\bimport\(\s*"(.+?)"/gm

test("src/core imports nothing of ours from outside its folder", () => {
  const files = globSync("**/*.ts", { cwd: core }).map((file) => resolve(core, file))
  assert.ok(files.length > 10)
  const outside: string[] = []
  for (const file of files) {
    for (const match of readFileSync(file, "utf8").matchAll(imports)) {
      const target = (match[1] ?? match[2]) as string
      const inside = target.startsWith(".")
        ? resolve(dirname(file), target).startsWith(core)
        : file.endsWith(".test.ts") && target.startsWith("node:")
      if (!inside) {
        outside.push(`${file.slice(core.length).split(sep).join("/")} imports ${target}`)
      }
    }
  }
  assert.deepEqual(outside, [])
})

test("src/ssh imports only src/core, Node, and what starts programs", () => {
  const ssh = resolve(core, "../ssh")
  const files = globSync("**/*.ts", { cwd: ssh }).filter((file) => !file.endsWith(".test.ts"))
  assert.ok(files.length > 2)
  for (const file of files) {
    for (const match of readFileSync(resolve(ssh, file), "utf8").matchAll(imports)) {
      const allowed = /^(?:node:|\.\/|\.\.\/core\/|\.\.\/config\/programs\.ts$)/
      assert.match(match[1] ?? match[2] ?? "", allowed, file)
    }
  }
})

test("the dialect of PostgreSQL is only named by its engine, its client and the tests", () => {
  const source = resolve(core, "..")
  const files = globSync("**/*.ts", { cwd: source })
    .map((file) => file.split(sep).join("/"))
    .filter(
      (file) =>
        !/^(?:engines\/postgresql|pg)\//.test(file) &&
        !file.endsWith(".test.ts") &&
        !file.endsWith("testing.ts"),
    )
  assert.ok(files.length > 200)
  const naming = files.filter((file) =>
    readFileSync(resolve(source, file), "utf8").includes("postgresqlDialect"),
  )
  assert.deepEqual(naming, [])
})

test("only src/services.ts reaches a driver: the others call the services", () => {
  const source = resolve(core, "..")
  const files = globSync("**/*.ts", { cwd: source })
    .map((file) => file.split(sep).join("/"))
    .filter((file) => !file.endsWith(".test.ts"))
  const reaching = files.filter((file) =>
    [...readFileSync(resolve(source, file), "utf8").matchAll(imports)].some((match) =>
      /\.driver\.ts$|\/drivers\.ts$/.test(match[1] ?? match[2] ?? ""),
    ),
  )
  assert.deepEqual(reaching.toSorted(), ["generated/drivers.ts", "services.ts"])
})

test("names and values are quoted by the dialect, not by the rules of PostgreSQL", () => {
  const source = resolve(core, "..")
  const files = globSync(
    ["ui", "cli", "sql", "db", "io"].map((folder) => `${folder}/**/*.ts`),
    {
      cwd: source,
    },
  )
    .map((file) => file.split(sep).join("/"))
    // `relationKey` of the first one is never shown: it only has to differ for two relations.
    .filter((file) => file !== "db/relations.ts" && !/test(?:ing)?\.ts$/.test(file))
  assert.ok(files.length > 200)
  for (const file of files) {
    const text = readFileSync(resolve(source, file), "utf8")
    // `dialect.quoteIdentifier` is not an import.
    assert.doesNotMatch(text, /import \{[^}]*\bquote(?:Identifier|Literal)\b/, file)
  }
})
