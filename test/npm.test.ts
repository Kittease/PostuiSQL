import assert from "node:assert/strict"
import { execFile, spawnSync } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import manifest from "../package.json" with { type: "json" }
import { extractArchive, isHost, type Target, targets } from "../scripts/archive.ts"
import {
  checkPackages,
  createMainPackage,
  createTargetPackage,
  installPackages,
  mainPackageName,
  npmCall,
  packageName,
} from "../scripts/npm-packages.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const directory = mkdtempSync(join(tmpdir(), "postuisql-npm-test-"))
after(() => rmSync(directory, { recursive: true, force: true }))
/** Where the program runs, so that it reads no file of the user: the search for a repository ends there. */
const home = mkdtempSync(join(directory, "home-"))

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
    cwd: home,
    encoding: "utf8",
    env: { ...process.env, HOME: home, USERPROFILE: home },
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

describe("installing the packages", { skip: host === undefined }, () => {
  /** Runs npm as the user does, with their configuration. */
  async function npmOfUser(args: string[], cwd: string): Promise<void> {
    const call = npmCall(args)
    await promisify(execFile)(call.command, call.args, { cwd, timeout: 180_000 })
  }

  /** Puts a package in the npm cache of the user, from a registry that then stops. */
  async function cacheForUser(name: string, file: string): Promise<void> {
    const server = createServer((request, response) => {
      if (request.url?.endsWith(".tgz")) {
        response.end(readFileSync(file))
        return
      }
      const { version } = manifest
      const dist = { tarball: `${process.env.npm_config_registry}/package.tgz` }
      response.setHeader("content-type", "application/json")
      response.end(
        JSON.stringify({
          name,
          "dist-tags": { latest: version },
          versions: { [version]: { name, version, dist } },
        }),
      )
    })
    await once(server.listen(0, "127.0.0.1"), "listening")
    try {
      const { port } = server.address() as AddressInfo
      process.env.npm_config_registry = `http://127.0.0.1:${port}`
      await npmOfUser(["cache", "add", `${name}@${manifest.version}`], directory)
    } finally {
      server.close()
      server.closeAllConnections()
    }
  }

  test("finds nothing in the npm cache of the user", async () => {
    assert.ok(host)
    const name = packageName(host)
    const user = mkdtempSync(join(directory, "user-"))
    const earlier = { ...process.env }
    try {
      process.env.npm_config_cache = join(user, "cache")
      process.env.npm_config_userconfig = join(user, "npmrc")
      await cacheForUser(name, packTarget(host, "published"))

      // The cache does hold it: the npm of the user installs it without the network.
      writeFileSync(join(user, "package.json"), "{}\n")
      await npmOfUser(["install", "--offline", "--no-audit", "--no-fund", main], user)
      assert.ok(existsSync(join(user, "node_modules", name)))

      const installed = mkdtempSync(join(directory, "installed-"))
      installPackages([main], installed)
      assert.ok(existsSync(join(installed, "node_modules", mainPackageName)))
      assert.equal(existsSync(join(installed, "node_modules", name)), false)
    } finally {
      for (const key of ["npm_config_cache", "npm_config_userconfig", "npm_config_registry"]) {
        if (earlier[key] === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = earlier[key]
        }
      }
    }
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
