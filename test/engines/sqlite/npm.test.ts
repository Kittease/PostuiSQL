// The process that owns a SQLite file starts from the JavaScript of the npm package too, in
// node_modules, where Node does not run TypeScript.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { compileProject } from "../../../scripts/npm-packages.ts"

const root = fileURLToPath(new URL("../../..", import.meta.url))
const directory = mkdtempSync(join(tmpdir(), "postuisql-npm-sqlite-"))
after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 10 }))

/** Compiles files with the rules of the npm package. Returns the directory of the JavaScript. */
function compile(name: string, rootDir: string, files: readonly string[]): string {
  const project = join(directory, `${name}.json`)
  const typeRoots = [join(root, "node_modules/@types")]
  const compilerOptions = { rootDir, typeRoots }
  const content = { extends: join(root, "tsconfig.npm.json"), compilerOptions, files }
  writeFileSync(project, JSON.stringify(content))
  const compiled = join(directory, "node_modules", name)
  mkdirSync(compiled, { recursive: true })
  writeFileSync(join(compiled, "package.json"), '{ "type": "module" }\n')
  compileProject(project, compiled)
  return compiled
}

test("the compiled program opens a file in its process", () => {
  const compiled = compile("connection", root, [join(root, "src/engines/sqlite/service.ts")])
  assert.ok(existsSync(join(compiled, "src/engines/sqlite/owner.js")))
  const file = join(directory, "empty.db")
  writeFileSync(file, "")
  const program = join(compiled, "program.js")
  writeFileSync(
    program,
    `import { createConnectionService } from "./src/engines/sqlite/service.js"
const target = { host: "", port: 0, database: process.argv[2], user: "", sslMode: "disable", sslRootCert: null, readOnly: false, engine: "sqlite" }
const connection = await createConnectionService().connect(target, null)
console.log(JSON.stringify((await connection.execute("SELECT ? || 'b'", ["a"])).rows))
await connection.close()
`,
  )
  const { status, stdout, stderr } = spawnSync(process.execPath, [program, file], {
    encoding: "utf8",
    timeout: 180_000,
  })
  assert.deepEqual([status, stdout, stderr], [0, '[["ab"]]\n', ""])
})

test("a program that starts a module left out of the package is refused", () => {
  const sources = join(directory, "sources")
  mkdirSync(sources)
  writeFileSync(join(sources, "package.json"), '{ "type": "module" }\n')
  const source = join(sources, "starts.ts")
  writeFileSync(source, 'export const started = new URL("./missing.ts", import.meta.url)\n')
  assert.throws(
    () => compile("starts", sources, [source]),
    /starts\.js starts \.\/missing\.ts, which is not in the package/,
  )
})
