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

test("the interface and the command line read the problem of an error, not its SQLSTATE", () => {
  const source = resolve(core, "..")
  const files = globSync(["ui/**/*.ts", "cli/**/*.ts"], { cwd: source }).filter(
    (file) => !file.endsWith(".test.ts") && !file.endsWith("testing.ts"),
  )
  assert.ok(files.length > 100)
  const found: string[] = []
  for (const file of files) {
    const text = readFileSync(resolve(source, file), "utf8")
    // Five digits and capitals with at least one digit, or a test on the class of a code.
    for (const [match] of text.matchAll(
      /(["'`])(?=[A-Z]*\d)[0-9A-Z]{5}\1|\bcode\??\.(?:startsWith|slice)\(/g,
    )) {
      found.push(`${file.split(sep).join("/")} has ${match}`)
    }
  }
  assert.deepEqual(found, [])
})

test("only an engine knows the numbers of its types: the others ask its registry", () => {
  const source = resolve(core, "..")
  const files = globSync(["ui/**/*.ts", "cli/**/*.ts", "io/**/*.ts"], { cwd: source })
  assert.ok(files.length > 100)
  const found: string[] = []
  for (const file of files) {
    const text = readFileSync(resolve(source, file), "utf8")
    const name = file.split(sep).join("/")
    // The tests are about PostgreSQL, whose numbers they can write.
    const isTest = /test(?:ing)?\.ts$/.test(name)
    for (const match of text.matchAll(imports)) {
      const target = match[1] ?? match[2] ?? ""
      if (/\/pg\/types\//.test(target) || (!isTest && /\/engines\/postgresql\//.test(target))) {
        found.push(`${name} imports ${target}`)
      }
    }
    if (!isTest) {
      // `new Set([20, 21`, `new Map([[28,`, `typeOid === 16`, `typeOid: 25`, `textOid = 25` and
      // `codec(25)`.
      const numbers =
        /new (?:Set|Map)(?:<[^(]*>)?\(\[\s*\[?\s*\d+,.*|[oO]id\b(?:\)? [=!]==|:| =) [1-9]\d*|\b(?:codec|operators|isOrdered|labels|output|elementOid)\(\d+\)/g
      found.push(...[...text.matchAll(numbers)].map(([list]) => `${name} has ${list}`))
    }
  }
  assert.deepEqual(found, [])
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
  const files = globSync(["ui/**/*.ts", "cli/**/*.ts", "sql/**/*.ts", "io/**/*.ts"], {
    cwd: source,
  })
    .map((file) => file.split(sep).join("/"))
    .filter((file) => !/test(?:ing)?\.ts$/.test(file))
  assert.ok(files.length > 200)
  const shared = [
    "apply",
    "change-parts",
    "changeset",
    "import",
    "import-check",
    "linked-rows",
    "referenced-rows",
  ]
  for (const file of [...files, ...shared.map((name) => `db/${name}.ts`)]) {
    const text = readFileSync(resolve(source, file), "utf8")
    // `dialect.quoteIdentifier` is not an import.
    assert.doesNotMatch(text, /import \{[^}]*\bquote(?:Identifier|Literal)\b/, file)
  }
})
