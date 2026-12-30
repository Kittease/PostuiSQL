// Proves that the checks refuse what they are there to refuse.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after, describe, test } from "node:test"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))
const biome = fileURLToPath(import.meta.resolve("@biomejs/biome/bin/biome"))
const temporary: string[] = []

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

function node(cwd: string, args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, args, { cwd, encoding: "utf8" })
  return { status, output: stdout + stderr }
}

after(() => {
  for (const directory of temporary) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe("typecheck", { concurrency: true }, () => {
  /** Runs the typecheck script of package.json on a copy of the project holding one source file. */
  function typecheck(source: string) {
    const directory = fixture({ "src/a.ts": source })
    for (const name of ["package.json", "tsconfig.json", "tsconfig.check.json"]) {
      copyFileSync(join(root, name), join(directory, name))
    }
    symlinkSync(join(root, "node_modules"), join(directory, "node_modules"), "junction")
    return node(directory, ["--run", "typecheck"])
  }

  const refused = {
    enums: "export enum Color { Red }\n",
    "parameter properties": "export class A { constructor(public name: string) {} }\n",
    namespaces: "export namespace N { export const a = 1 }\n",
  }
  for (const [name, source] of Object.entries(refused)) {
    test(`refuses ${name}`, () => {
      const { status, output } = typecheck(source)
      assert.notEqual(status, 0)
      assert.match(output, /TS1294/)
    })
  }

  test("refuses an unchecked indexed access", () => {
    const { status, output } = typecheck(
      "export function first(names: string[]): string {\n  return names[0]\n}\n",
    )
    assert.notEqual(status, 0)
    assert.match(output, /src\/a\.ts.*TS2322/)
  })

  test("accepts a checked indexed access", () => {
    const { status, output } = typecheck(
      'export function first(names: string[]): string {\n  return names[0] ?? ""\n}\n',
    )
    assert.equal(status, 0, output)
  })

  test("accepts erasable syntax", () => {
    const { status, output } = typecheck(
      'export type Color = "red"\nexport const a: Color = "red"\n',
    )
    assert.equal(status, 0, output)
  })
})

describe("lint", () => {
  function lint(source: string) {
    const directory = fixture({ "a.ts": source })
    copyFileSync(join(root, "biome.json"), join(directory, "biome.json"))
    return node(directory, [biome, "check", "--error-on-warnings", "."])
  }

  test("refuses a formatting violation", () => {
    const { status, output } = lint("export const a   =  'b';\n")
    assert.notEqual(status, 0)
    assert.match(output, /format/)
  })

  test("accepts formatted code", () => {
    const { status, output } = lint('export const a = "b"\n')
    assert.equal(status, 0, output)
  })
})

describe("build", () => {
  test("refuses a package that needs a Node island and removes the old executable", () => {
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
    const { status, output } = node(directory, [
      join(root, "scripts/build.ts"),
      "app.ts",
      join("out", "app"),
    ])
    assert.notEqual(status, 0)
    assert.match(output, /SC8002/)
    assert.equal(existsSync(join(directory, "out/app")), false)
  })
})
