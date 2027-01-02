// The names that the sources have in an executable: see scripts/source-names.ts. `npm run smoke` checks
// those of the app itself.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after, describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { buildLimit } from "../scripts/limits.ts"
import { foldersIn, shortenNames } from "../scripts/source-names.ts"

// The real path, as scriptc gives it: the temporary directory of macOS is behind a link.
const temporary = realpathSync.native(mkdtempSync(join(tmpdir(), "postuisql-names-")))
const sourceNames = new URL("../scripts/source-names.ts", import.meta.url).href
const root = fileURLToPath(new URL("..", import.meta.url))

after(() => rmSync(temporary, { recursive: true, force: true, maxRetries: 10 }))

const sources = {
  "src/main.ts": `import { fail } from "./deep/fail.ts"
try {
  fail(process.argv.length)
} catch (error) {
  console.log(error instanceof Error ? error.stack : "")
}
`,
  "src/deep/fail.ts": `export function fail(count: number): never {
  throw new Error(\`failed with \${count}\`)
}
`,
}

/** Builds the same program in a folder of this name. Returns the folder and the executable. */
function buildIn(name: string, files: Record<string, string> = sources) {
  const folder = join(temporary, name)
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, file)), { recursive: true })
    writeFileSync(join(folder, file), text)
  }
  const executable = join(folder, "dist", "program.exe")
  const options = [["--node-islands=off"], ["--strip", "--no-keep-llvm"]]
  const call = [join(folder, "src", "main.ts"), executable, ...options, folder]
  const program = `import { buildWithShortNames } from ${JSON.stringify(sourceNames)}
    const end = await buildWithShortNames(...${JSON.stringify(call)})
    process.exitCode = end.status ?? 1`
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ["--input-type=module", "--eval", program],
    { cwd: root, encoding: "utf8", timeout: buildLimit(600_000) },
  )
  return { folder, executable, status, output: stdout + stderr }
}

describe("a program built in two folders", () => {
  const short = buildIn("short")
  const long = buildIn(`short${"-and-longer".repeat(2).slice(0, 20)}`)

  test("builds, and leaves nothing else", () => {
    for (const { status, output, executable } of [short, long]) {
      assert.equal(status, 0, output)
      assert.doesNotMatch(output, /from-lowered/)
      assert.deepEqual(readdirSync(dirname(executable)), ["program.exe"])
    }
  })

  test("has the same size, though one path is 20 characters longer", () => {
    assert.equal(long.folder.length - short.folder.length, 20)
    assert.equal(statSync(long.executable).size, statSync(short.executable).size)
  })

  test("names neither folder, nor the one of the user", () => {
    for (const { folder, executable } of [short, long]) {
      assert.deepEqual(foldersIn(executable, folder, temporary), [])
    }
  })

  test("still names the file, the line and the column in the stack of an error", () => {
    for (const { executable } of [short, long]) {
      const { stdout } = spawnSync(executable, { encoding: "utf8", timeout: 120_000 })
      const lines = stdout.trimEnd().split(/\r?\n/)
      assert.match(lines[0] ?? "", /^Error: failed with \d+$/)
      assert.equal(lines[1], "    at fail (src/deep/fail.ts:2:9)")
      assert.equal(lines[2], "    at src/main.ts:3:8")
    }
  })
})

test("an executable that names the folder of its build is found", () => {
  const { folder, executable, status, output } = buildIn("named", {
    "src/main.ts": "console.log(import.meta.filename)\n",
  })
  assert.equal(status, 0, output)
  assert.deepEqual(foldersIn(executable, folder, temporary), [folder, temporary])
  // Not the folder of someone whose name only starts the same.
  assert.deepEqual(foldersIn(executable, folder.slice(0, -1), temporary.slice(0, -1)), [])
})

test("a program that does not compile fails, and names its real file", () => {
  const { folder, status, output } = buildIn("wrong", { "src/main.ts": 'eval("1" + missing)\n' })
  assert.notEqual(status, 0)
  assert.match(output, /main\.ts/)
  assert.deepEqual(readdirSync(join(folder, "dist")), [])
})

describe("the names in a lowered program", () => {
  const number = (value: number): number[] =>
    value < 0x80 ? [value] : [(value % 0x80) + 0x80, ...number(Math.floor(value / 0x80))]
  const string = (text: string) => {
    const bytes = Buffer.from(text, "utf8")
    return [0, ...number(bytes.length * 2), ...bytes]
  }
  /** One with these sources, as scriptc 0.6.0 writes it. */
  const program = (
    entry: string,
    files: readonly string[],
    json: string,
    functions: readonly number[] = [1, 2, 3],
  ) =>
    Buffer.from([
      ...Buffer.from("SCLP\x01", "latin1"),
      ...string("layout"),
      ...number(17),
      ...string(JSON.stringify({ entry })),
      ...number(1),
      ...string("[]"),
      ...number(files.length + 1),
      ...files.flatMap((file) => [...string(file), ...string(`// ${file}`)]),
      // A source with half of a character, which is no UTF-8, and one with the text of another.
      ...[...string("other"), 0, 5, 0x00, 0xd8],
      ...string(json),
      ...functions,
    ])

  const main = "src/main.ts"
  const other = "node_modules/tui/a.ts"

  test("are short, and what else the file has stays", () => {
    const from = program(
      "scriptc:root/src/main.ts",
      [`scriptc:root/${main}`, `scriptc:root/${other}`],
      `{"sourceFile":"scriptc:root/${main}","text":"scriptc:root/"}`,
    )
    const names = shortenNames(from, "/home/ada/shop", main)
    const text = names.toString("latin1")
    assert.ok(text.includes(`{"sourceFile":"${main}","text":"scriptc:root/"}`), text)
    assert.ok(text.includes(Buffer.from(string(main)).toString("latin1")), text)
    assert.ok(text.includes(Buffer.from(string(other)).toString("latin1")), text)
    // The texts of the sources are not names.
    assert.ok(text.includes(`// scriptc:root/${main}`), text)
    assert.deepEqual([...names.subarray(-3)], [1, 2, 3])
  })

  test("are short in the functions that are in JSON, which scriptc writes among the others", () => {
    const named = (file: string) => `{"name":"é","loc":{"file":"${file}","start":1}}`
    const jsonOf = (file: string) => [1, ...string(named(file))]
    // What comes around them, with bytes that could start one: no object, too long, no end.
    const around = [0, 1, 0, 4, 0x61, 0x62, 1, 0, 0x7e, 0x7b, 1, 0, 6, 0x7b, 0x61, 0x7d]
    const last = [1, 0, 0xff, 0xff]
    const functions = (file: string) => [
      ...[...around, ...jsonOf(file), ...jsonOf(file), ...around],
      ...[...jsonOf(file), ...last],
    ]
    const from = program("scriptc:root/src/main.ts", [], "{}", functions(`scriptc:root/${other}`))
    const names = shortenNames(from, "/home/ada/shop", main)
    const expected = functions(other)
    assert.deepEqual([...names.subarray(-expected.length)], expected)
  })

  test("start from the project when scriptc took another folder", () => {
    const below = program("scriptc:root/main.ts", ["scriptc:root/ui/app.ts"], "{}")
    const inside = shortenNames(below, "/home/ada/shop", main)
    assert.ok(inside.includes(Buffer.from(string("src/ui/app.ts"))), inside.toString("latin1"))
    const above = program("scriptc:root/shop/src/main.ts", [`scriptc:root/shop/${other}`], "{}")
    const names = shortenNames(above, "/home/ada/shop", main)
    assert.ok(names.includes(Buffer.from(string(other))), names.toString("latin1"))
  })

  test("are short when scriptc wrote the whole path", () => {
    const from = program("/home/ada/shop/src/main.ts", [`/home/ada/shop/${main}`], "{}")
    assert.ok(shortenNames(from, "/home/ada/shop", main).includes(Buffer.from(string(main))))
  })

  test("are not looked for in a format that is not known", () => {
    for (const bytes of ["SCLP\x02", "SCIR\x01", ""]) {
      assert.throws(() => shortenNames(Buffer.from(bytes, "latin1"), "/shop", main), {
        message: /another format than 0\.6\.0/,
      })
    }
    const whole = program("scriptc:root/src/main.ts", [], "{}")
    assert.throws(() => shortenNames(whole.subarray(0, 20), "/shop", main), {
      message: "The lowered program of scriptc ends too early.",
    })
  })
})
