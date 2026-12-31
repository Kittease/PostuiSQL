import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import manifest from "../package.json" with { type: "json" }
import { extractArchive, isHost, type Target, targets } from "../scripts/archive.ts"
import {
  checkPackages,
  createMainPackage,
  createTargetPackage,
  installPackages,
  mainPackageName,
  packageName,
} from "../scripts/npm-packages.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const directory = mkdtempSync(join(tmpdir(), "postuisql-npm-test-"))
after(() => rmSync(directory, { recursive: true, force: true }))

/** Packs a shell script as the executable of a target, in a new directory. */
function packTarget(target: Target, script: string): string {
  const work = mkdtempSync(join(directory, "target-"))
  const executable = join(work, "program")
  writeFileSync(executable, script, { mode: 0o755 })
  const content = { executable, license: join(root, "LICENSE"), thirdPartyLicenses: "tui\n" }
  return createTargetPackage(target, manifest.version, content, work)
}

/** Extracts a package and returns its directory and its manifest. */
function unpack(file: string) {
  const extracted = mkdtempSync(join(directory, "extracted-"))
  extractArchive(file, extracted)
  const path = join(extracted, "package")
  return { path, json: JSON.parse(readFileSync(join(path, "package.json"), "utf8")) }
}

/** Installs packages in a new directory and returns the path of the command. */
function install(...files: string[]): string {
  return installPackages(files, mkdtempSync(join(directory, "installed-")))
}

function run(args: string[], input = "") {
  const { status, signal, stdout, stderr, pid } = spawnSync(process.execPath, args, {
    encoding: "utf8",
    input,
    timeout: 180_000,
  })
  return { status, signal, stdout, stderr, pid }
}

const main = createMainPackage(manifest.version, directory)
const host = targets.find(isHost)
// A shell script cannot stand in for an executable on Windows. There, npm run package proves it.
const skip = process.platform === "win32" || host === undefined

describe("the package of a target", () => {
  for (const target of targets) {
    test(`${packageName(target)} is for one system and holds its executable`, () => {
      const { path, json } = unpack(packTarget(target, "program"))
      assert.equal(json.name, `@postuisql/${target.platform}-${target.arch}`)
      assert.deepEqual(json.publishConfig, { access: "public" })
      assert.equal(json.version, manifest.version)
      assert.deepEqual([json.os, json.cpu], [[target.platform], [target.arch]])
      assert.deepEqual(json.libc, target.platform === "linux" ? ["glibc"] : undefined)
      assert.deepEqual(
        readdirSync(path).sort(),
        ["LICENSE", "THIRD_PARTY_LICENSES.txt", "package.json", target.executable].sort(),
      )
      assert.equal(readFileSync(join(path, target.executable), "utf8"), "program")
    })
  }
})

describe("the package of the command", () => {
  const { path, json } = unpack(main)

  test("is @postuisql/cli, and installs the command postuisql", () => {
    assert.equal(mainPackageName, "@postuisql/cli")
    assert.equal(json.name, mainPackageName)
    assert.deepEqual(Object.keys(json.bin), ["postuisql"])
    assert.deepEqual(json.publishConfig, { access: "public" })
  })

  test("asks for the same version of the package of every target", () => {
    assert.equal(json.version, manifest.version)
    assert.deepEqual(
      json.optionalDependencies,
      Object.fromEntries(targets.map((target) => [packageName(target), manifest.version])),
    )
  })

  test("holds the program as JavaScript, without its tests", () => {
    const files = readdirSync(path, { recursive: true, encoding: "utf8" })
    assert.ok(files.includes(join("src", "main.js")))
    assert.deepEqual(
      files.filter((file) => /\.ts$|\.test\./.test(file)),
      [],
    )
    for (const file of ["LICENSE", "README.md", json.bin.postuisql]) {
      assert.ok(existsSync(join(path, file)), file)
    }
  })

  test("brings tui and its licence, without the compiler that tui depends on", () => {
    const tui = JSON.parse(readFileSync(join(path, "node_modules/tui/package.json"), "utf8"))
    assert.deepEqual(json.dependencies, { tui: tui.version })
    assert.equal(tui.dependencies, undefined)
    assert.ok(existsSync(join(path, "node_modules/tui/LICENSE")))
    assert.deepEqual(readdirSync(join(path, "node_modules")), ["tui"])
  })
})

describe("without the package of the system, the installed command", () => {
  const command = install(main)

  test("runs the sources", () => {
    const { status, stdout, stderr } = run([command, "--version"])
    assert.deepEqual([status, stdout, stderr], [0, `${manifest.version}\n`, ""])
  })

  test("answers like the program in the repository", () => {
    for (const args of [["commands", "--format", "json"], ["comands"], []]) {
      const { pid: _, ...installed } = run([command, ...args])
      const { pid: __, ...expected } = run([join(root, "src", "main.ts"), ...args])
      assert.deepEqual(installed, expected)
    }
  })

  test("asks for a newer Node when this one cannot run them", () => {
    const old = join(directory, "old-node.mjs")
    writeFileSync(
      old,
      'Object.defineProperty(process, "versions", { value: { ...process.versions, node: "22.15.0" } })\n',
    )
    const { status, stdout, stderr } = run([
      "--import",
      new URL(`file://${old.replaceAll("\\", "/").replace(/^(?!\/)/, "/")}`).href,
      command,
      "--version",
    ])
    assert.deepEqual([status, stdout], [1, ""])
    assert.match(stderr, /needs Node 24 or later on this system, and this is Node 22\.15\.0\./)
  })
})

describe("with the package of the system, the installed command", { skip }, () => {
  function installHost(script: string): string {
    assert.ok(host)
    return install(main, packTarget(host, `#!/bin/sh\n${script}\n`))
  }

  test("gives way to the executable, with its arguments, input and exit code", () => {
    const command = installHost('echo "$$"; for each in "$@"; do echo "<$each>"; done; cat; exit 4')
    const { status, stdout, stderr, pid } = run([command, "query", "a b", ""], "SELECT 1")
    assert.equal(stdout, `${pid}\n<query>\n<a b>\n<>\nSELECT 1`)
    assert.deepEqual([status, stderr], [4, ""])
  })

  test("ends with the signal that stops the executable", () => {
    assert.equal(run([installHost("kill -TERM $$")]).signal, "SIGTERM")
  })
})

describe("checking the packages", () => {
  const print = (version: string) => `#!/bin/sh\necho ${version}\n`

  test("runs the executable on its own system", { skip }, () => {
    assert.ok(host)
    const good = packTarget(host, print(manifest.version))
    assert.equal(checkPackages(main, good, host, manifest.version), true)
    const wrong = packTarget(host, print("0.0.0"))
    assert.throws(
      () => checkPackages(main, wrong, host, manifest.version),
      /does not print its version with the executable: .*0\.0\.0/,
    )
  })

  test("only runs the sources for another system", () => {
    const other = targets.find((target) => !isHost(target))
    assert.ok(other)
    const file = packTarget(other, print("0.0.0"))
    assert.equal(checkPackages(main, file, other, manifest.version), false)
  })
})
