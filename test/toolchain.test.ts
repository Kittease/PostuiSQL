// Proves that the checks refuse what they are there to refuse.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import {
  copyFileSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, sep } from "node:path"
import { after, describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { readJobs } from "../scripts/limits.ts"
import { describeCrash, findSelfArrays, isRefused } from "../scripts/native-findings.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const biome = fileURLToPath(import.meta.resolve("@biomejs/biome/bin/biome"))
const temporary: string[] = []

/** Each test starts a program, and many of them scriptc. */
const concurrency = readJobs() ?? true

/** Writes files in a new temporary directory and returns its path. */
function fixture(files: Record<string, string>): string {
  const directory = mkdtempSync(join(tmpdir(), "postuisql-"))
  temporary.push(directory)
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, name)), { recursive: true })
    writeFileSync(join(directory, name), content)
  }
  return directory
}

/** Runs Node without blocking, so that concurrent tests do run at the same time. */
function node(
  cwd: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ status: number | null; output: string }> {
  return new Promise((done) => {
    const child = execFile(process.execPath, args, { cwd, env }, (_error, stdout, stderr) => {
      done({ status: child.exitCode, output: stdout + stderr })
    })
  })
}

/** Writes a copy of the project that holds only the given source files. */
function project(files: Record<string, string>): string {
  const directory = fixture(files)
  for (const name of ["package.json", "tsconfig.json", "tsconfig.check.json"]) {
    copyFileSync(join(root, name), join(directory, name))
  }
  symlinkSync(join(root, "node_modules"), join(directory, "node_modules"), "junction")
  return directory
}

after(() => {
  for (const directory of temporary) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe("typecheck", { concurrency }, () => {
  /** Runs the typecheck script of package.json on a copy of the project holding one source file. */
  function typecheck(source: string) {
    return node(project({ "src/a.ts": source }), ["--run", "typecheck"])
  }

  const refused = {
    enums: "export enum Color { Red }\n",
    "parameter properties": "export class A { constructor(public name: string) {} }\n",
    namespaces: "export namespace N { export const a = 1 }\n",
  }
  for (const [name, source] of Object.entries(refused)) {
    test(`refuses ${name}`, async () => {
      const { status, output } = await typecheck(source)
      assert.notEqual(status, 0)
      assert.match(output, /TS1294/)
    })
  }

  test("refuses an unchecked indexed access", async () => {
    const { status, output } = await typecheck(
      "export function first(names: string[]): string {\n  return names[0]\n}\n",
    )
    assert.notEqual(status, 0)
    assert.match(output, /src\/a\.ts.*TS2322/)
  })

  test("accepts a checked indexed access", async () => {
    const { status, output } = await typecheck(
      'export function first(names: string[]): string {\n  return names[0] ?? ""\n}\n',
    )
    assert.equal(status, 0, output)
  })

  test("accepts erasable syntax", async () => {
    const { status, output } = await typecheck(
      'export type Color = "red"\nexport const a: Color = "red"\n',
    )
    assert.equal(status, 0, output)
  })
})

describe("lint", { concurrency }, () => {
  function lint(source: string) {
    const directory = fixture({ "a.ts": source })
    copyFileSync(join(root, "biome.json"), join(directory, "biome.json"))
    return node(directory, [biome, "check", "--error-on-warnings", "."])
  }

  test("refuses a formatting violation", async () => {
    const { status, output } = await lint("export const a   =  'b';\n")
    assert.notEqual(status, 0)
    assert.match(output, /format/)
  })

  test("refuses a non-null assertion on an index", async () => {
    const { status, output } = await lint(
      "export function first(names: string[]): string {\n  return names[0]!\n}\n",
    )
    assert.notEqual(status, 0)
    assert.match(output, /noNonNullAssertion/)
  })

  function lintAt(file: string, source: string) {
    const directory = fixture({ [file]: source })
    copyFileSync(join(root, "biome.json"), join(directory, "biome.json"))
    return node(directory, [biome, "check", "--error-on-warnings", "."])
  }

  // On Windows, scriptc gives them the wrong name: see src/config/disk.ts.
  const creating = 'import { rmSync } from "node:fs"\n\nrmSync("a")\n'
  const refused = {
    "a function that removes files": creating,
    "all of node:fs": 'import * as files from "node:fs"\n\nfiles.mkdirSync("a")\n',
    "node:fs/promises": 'import { rm } from "node:fs/promises"\n\nawait rm("a")\n',
  }
  for (const [name, source] of Object.entries(refused)) {
    test(`refuses ${name} in src`, async () => {
      const { status, output } = await lintAt("src/ui/a.ts", source)
      assert.notEqual(status, 0)
      assert.match(output, /noRestrictedImports/)
      assert.match(output, /src\/config\/disk\.ts/)
    })
  }

  // On Windows, one of the current folder would run: see src/config/programs.ts.
  const starting = {
    spawn: 'import { spawn } from "node:child_process"\n\nspawn("ssh")\n',
    spawnSync: 'import { spawnSync } from "node:child_process"\n\nspawnSync("ssh")\n',
    execFile: 'import { execFile } from "node:child_process"\n\nexecFile("ssh")\n',
    exec: 'import { exec } from "node:child_process"\n\nexec("ssh")\n',
    fork: 'import { fork } from "node:child_process"\n\nfork("a.ts")\n',
    "all of node:child_process": 'import * as all from "node:child_process"\n\nall.spawn("ssh")\n',
    "child_process, without node:": 'import { spawn } from "child_process"\n\nspawn("ssh")\n',
  }
  for (const [name, source] of Object.entries(starting)) {
    test(`refuses ${name} in src, and accepts it in tests`, async () => {
      for (const file of ["src/ssh/a.ts", "src/config/a.ts"]) {
        const { status, output } = await lintAt(file, source)
        assert.notEqual(status, 0)
        assert.match(output, /noRestrictedImports/)
        assert.match(output, /src\/config\/programs\.ts/)
      }
      const accepted = await lintAt("src/ssh/a.test.ts", source)
      assert.doesNotMatch(accepted.output, /noRestrictedImports/)
    })
  }

  test("only two files of src are excepted, and start programs themselves", () => {
    const exception = "biome-ignore lint/style/noRestrictedImports"
    const excepted = globSync("src/**/*.ts", { cwd: root }).filter((file) =>
      readFileSync(join(root, file), "utf8").includes(exception),
    )
    assert.deepEqual(excepted.map((file) => file.split(sep).join("/")).toSorted(), [
      "src/config/programs.ts",
      // `fork` gives the full path of this program.
      "src/engines/sqlite/owner-process.ts",
    ])
  })

  // They bring large parts of the runtime of scriptc: see "Native build rules" in docs/spec.md.
  const large = {
    publicEncrypt:
      'import { publicEncrypt } from "node:crypto"\n\npublicEncrypt("a", Buffer.of(1))\n',
    pathToFileURL: 'import { pathToFileURL } from "node:url"\n\npathToFileURL("a")\n',
  }
  for (const [name, source] of Object.entries(large)) {
    test(`refuses ${name} in src, and accepts it in tests`, async () => {
      const { status, output } = await lintAt("src/engines/a.ts", source)
      assert.notEqual(status, 0)
      assert.match(output, /noRestrictedImports/)
      assert.match(output, /MB to the executable/)
      const accepted = await lintAt("src/engines/a.test.ts", source)
      assert.equal(accepted.status, 0, accepted.output)
    })
  }

  test("accepts reading in src, and any function in disk.ts and in tests", async () => {
    const reading = 'import { readFileSync } from "node:fs"\n\nreadFileSync("a")\n'
    const all = await Promise.all([
      lintAt("src/a.ts", reading),
      lintAt("src/config/disk.ts", creating),
      lintAt("src/ui/a.test.ts", creating),
      lintAt("test/a.ts", creating),
    ])
    for (const { status, output } of all) {
      assert.equal(status, 0, output)
    }
  })

  test("accepts formatted code", async () => {
    const { status, output } = await lint('export const a = "b"\n')
    assert.equal(status, 0, output)
  })
})

describe("build", () => {
  test("refuses a package that needs a Node island and removes the old executable", async () => {
    // Changing accessors at run time is one of the reasons `pg` cannot compile to native code.
    const directory = fixture({
      "package.json": '{ "type": "module" }',
      "app.ts": 'import dynamic from "dynamic"\nconsole.log(dynamic.value)\n',
      "node_modules/dynamic/package.json":
        '{ "name": "dynamic", "version": "1.0.0", "main": "index.js", "types": "index.d.ts" }',
      "node_modules/dynamic/index.d.ts":
        "declare const dynamic: { value: number }\nexport default dynamic\n",
      "node_modules/dynamic/index.js":
        "module.exports = {}\nmodule.exports.__defineGetter__('value', function () { return 1 })\n",
      "out/app": "an older executable",
    })
    const { status, output } = await node(directory, [
      join(root, "scripts/build.ts"),
      "app.ts",
      join("out", "app"),
    ])
    assert.notEqual(status, 0)
    assert.match(output, /SC8002/)
    assert.equal(existsSync(join(directory, "out/app")), false)
  })
})

describe("crash of scriptc on Windows", () => {
  const refused = [
    "type A = string | A[]\n",
    "export type A =\n  | string\n  | readonly A[]\n  | { b: string }\nconst c = 1\n",
    "type A = null | Array<A>\n",
    "type A = ReadonlyArray<A> | number\n",
  ]
  for (const source of refused) {
    test(`finds the array in ${JSON.stringify(source)}`, () => {
      assert.deepEqual(findSelfArrays(`// first\n${source}`), [{ name: "A", line: 2 }])
    })
  }

  const accepted = [
    "type A = string | B\ninterface B { items: A[] }\n",
    "type A = { items: A[]; more: { b: A[] } }\n",
    "type A = string\nconst list: A[] = []\n",
    "type A = string | BA[]\n",
  ]
  for (const source of accepted) {
    test(`accepts ${JSON.stringify(source)}`, () => {
      assert.deepEqual(findSelfArrays(source), [])
    })
  }

  test("has a message, since scriptc prints nothing then", () => {
    assert.match(describeCrash(0xc00000fd) ?? "", /stack overflow/)
    assert.equal(describeCrash(1), null)
    assert.equal(describeCrash(null), null)
  })
})

test("npm ci installs the compiler, so that parallel tests do not each try to", () => {
  // scriptc installs itself when it first runs. Windows refuses to replace an executable in use.
  const { scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  assert.equal(scripts.prepare, "node node_modules/scriptc/launcher.mjs --version")
})

test("every script that reads the registries writes them first", () => {
  const { scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  const generate = "node scripts/generate.ts"
  assert.equal(scripts.postinstall, generate)
  for (const name of [
    ...["dev", "lint", "typecheck", "test", "test:int", "check:native", "build", "smoke"],
    ...["test:e2e", "package", "docs"],
  ]) {
    assert.ok(scripts[name], name)
    assert.equal(scripts[`pre${name}`], generate, name)
  }
})

describe("CI workflow", () => {
  const workflow = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")

  test("runs every step of npm run verify, and the integration tests", () => {
    const { scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
    const steps: string[] = scripts.verify.split(" && ")
    for (const step of [...steps, "npm run test:int"]) {
      assert.ok(workflow.split("\n").includes(`      - run: ${step}`), `${step} is missing`)
    }
  })

  test("runs the scenarios with the integration tests", () => {
    const { scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
    const patternsOf = (name: string): string[] =>
      [...scripts[name].matchAll(/"([^"]+)"/g)].map(([, pattern]) => pattern ?? "")
    const files = globSync(patternsOf("test:e2e"), { cwd: root })
    assert.ok(files.length > 0)
    const all = globSync(patternsOf("test:int"), { cwd: root })
    assert.deepEqual(
      files.filter((file) => !all.includes(file)),
      [],
    )
  })

  test("runs each check even when an earlier one failed", () => {
    const { scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
    for (const step of scripts.verify.split(" && ")) {
      const [, options = ""] = workflow.split(`      - run: ${step}\n`)
      assert.match(options, /^( {8}id: \w+\n)? {8}if: \$\{\{ !cancelled\(\) && /, step)
    }
  })

  for (const name of ["ci.yml", "binaries.yml"]) {
    test(`${name} uses no secret, and pins every action to a commit`, () => {
      const text = readFileSync(join(root, ".github/workflows", name), "utf8")
      assert.doesNotMatch(text, /\$\{\{[^}]*\bsecrets\b/)
      const actions = [...text.matchAll(/uses: (.*)/g)].map(([, action]) => action ?? "")
      assert.ok(actions.length > 0)
      for (const action of actions) {
        assert.match(action, /^[\w-]+\/[\w-]+@[0-9a-f]{40} # v\d/)
      }
    })
  }
})

describe("native check", { concurrency }, () => {
  const main = 'console.log("started")\n'

  function check(files: Record<string, string>, env?: NodeJS.ProcessEnv) {
    const directory = project({ "src/main.ts": main, ...files })
    return node(directory, [join(root, "scripts/check-native.ts")], env)
  }

  test("is part of npm run verify", () => {
    const { scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
    assert.match(scripts.verify, /npm run check:native/)
    assert.equal(scripts["check:native"], "node scripts/check-native.ts")
  })

  test("refuses what scriptc cannot compile in modules that nothing imports", async () => {
    const plural = 'new Intl.PluralRules("ar").select(1)'
    const { status, output } = await check({
      "src/function.ts": `export function a(): string {\n  return ${plural}\n}\n`,
      "src/arrow.ts": `export const a = (): string =>\n  ${plural}\n`,
      "src/generic.ts": `export function a<T>(b: T): string {\n  return ${plural} + String(b)\n}\n`,
      "src/method.ts": `export class A {\n  b(): string {\n    return ${plural}\n  }\n}\n`,
    })
    assert.notEqual(status, 0)
    for (const place of ["function.ts:2", "arrow.ts:2", "generic.ts:2", "method.ts:3"]) {
      assert.match(output, new RegExp(`${place}:\\d+ - refused SC2020`))
    }
    assert.match(output, /Native check failed: 4 to fix/)
  })

  test("refuses a statement that would throw at run time", async () => {
    const { status, output } = await check({
      "src/a.ts":
        "export function a(): unknown {\n  const all: any = Intl\n  return new all.PluralRules('ar')\n}\n",
    })
    assert.notEqual(status, 0)
    assert.match(output, /a\.ts:\d+:\d+ - refused SC\d+: .*throws when this line runs/)
  })

  test("checks for Windows a project that does not call it, on every system", async () => {
    // Only the report is read: the build needs the runtime of scriptc for Windows.
    const { status, output } = await check(
      { "src/a.ts": 'export const a = (): string => new Intl.PluralRules("ar").select(1)\n' },
      { ...process.env, SCRIPTC_TARGET: "x86_64-windows-gnu" },
    )
    assert.notEqual(status, 0)
    assert.match(output, /a\.ts:1:\d+ - refused SC2020/)
    assert.match(output, /Native check failed: 1 to fix/)
    assert.doesNotMatch(output, /FFI/)
  })

  test("refuses a type that crashes scriptc on Windows, on every system", async () => {
    const { status, output } = await check({ "src/a.ts": "export type A = string | A[]\n" })
    assert.notEqual(status, 0)
    assert.match(output, /src\/a\.ts:1 - A\n/)
  })

  test("refuses to pass when it finds no module", async () => {
    const { status, output } = await node(project({}), [join(root, "scripts/check-native.ts")])
    assert.notEqual(status, 0)
    assert.match(output, /no module found under src/)
  })

  test("reports a performance hint without failing", async () => {
    const { status, output } = await check({
      "src/a.ts":
        "export function a(o: any): unknown {\n  let sum = 0\n  for (const b of o) sum += b.c\n  return sum\n}\n",
    })
    assert.equal(status, 0, output)
    assert.match(output, /a\.ts:\d+:\d+ - note SC61\d\d/)
  })

  test("accepts a module that compiles, and ignores tests", async () => {
    const { status, output } = await check({
      "src/a.ts": "export const a = 1\n",
      "src/a.test.ts": "throw new Error('loaded')\n",
    })
    assert.equal(status, 0, output)
    assert.match(output, /Native check passed: 2 modules/)
    assert.doesNotMatch(output, /started/)
  })

  const ours = "/project/src/a.ts"
  const dependency = "/project/node_modules/tui/a.ts"
  const rule: [
    refused: boolean,
    severity: string,
    category: string,
    scope: string,
    file: string,
  ][] = [
    [true, "error", "unsupported", "reached", ours],
    [true, "error", "unsupported", "unreached", ours],
    [true, "error", "unsupported", "deferred", ours],
    [true, "warning", "divergence", "reached", ours],
    [true, "warning", "a category added later", "reached", ours],
    [false, "warning", "performance", "reached", ours],
    [true, "error", "unsupported", "reached", dependency],
    [true, "error", "unsupported", "deferred", dependency],
    [false, "error", "unsupported", "unreached", dependency],
    [false, "warning", "divergence", "reached", dependency],
  ]
  for (const [refused, severity, category, scope, file] of rule) {
    const place = file === ours ? "our code" : "a dependency"
    test(`${refused ? "refuses" : "allows"} in ${place}: ${severity}, ${category}, ${scope}`, () => {
      const finding = { code: "SC1", line: 1, column: 1, message: "" }
      assert.equal(isRefused({ ...finding, severity, category, scope, file }), refused)
    })
  }
})
