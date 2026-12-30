import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, test } from "node:test"
import {
  archiveName,
  checkArchive,
  createArchive,
  extractArchive,
  isHost,
  joinLicenses,
  type Target,
  targets,
} from "../scripts/archive.ts"

const directory = mkdtempSync(join(tmpdir(), "postuisql-archive-"))
after(() => rmSync(directory, { recursive: true, force: true }))

/** Packs a shell script as the executable of a target, in a new directory. */
function pack(target: Target, script: string): string {
  const work = mkdtempSync(join(directory, "work-"))
  writeFileSync(join(work, "program"), script, { mode: 0o755 })
  writeFileSync(join(work, "LICENSE"), "MIT License\n")
  const content = {
    executable: join(work, "program"),
    license: join(work, "LICENSE"),
    thirdPartyLicenses: "tui\n",
  }
  return createArchive(target, "1.2.3", content, join(work, "release"))
}

const host = targets.find(isHost)
const other = targets.find((target) => !isHost(target) && target.extension === ".tar.gz")
assert.ok(other)

test("archives are named postuisql-<version>-<os>-<arch>", () => {
  assert.deepEqual(
    targets.map((target) => archiveName("1.2.3", target) + target.extension),
    [
      "postuisql-1.2.3-macos-arm64.tar.gz",
      "postuisql-1.2.3-macos-x64.tar.gz",
      "postuisql-1.2.3-linux-x64.tar.gz",
      "postuisql-1.2.3-linux-arm64.tar.gz",
      "postuisql-1.2.3-windows-x64.zip",
    ],
  )
})

describe("an archive", () => {
  for (const target of targets) {
    const skip = target.extension === ".zip" && process.platform === "linux"
    test(`of ${target.name} holds the executable and the licences`, { skip }, () => {
      const archive = pack(target, "program")
      const extracted = mkdtempSync(join(directory, "extracted-"))
      extractArchive(archive, extracted)

      const name = `postuisql-1.2.3-${target.name}`
      assert.deepEqual(readdirSync(extracted), [name])
      const root = join(extracted, name)
      assert.deepEqual(
        readdirSync(root).sort(),
        ["LICENSE", "THIRD_PARTY_LICENSES.txt", target.executable].sort(),
      )
      assert.equal(readFileSync(join(root, target.executable), "utf8"), "program")
      assert.equal(readFileSync(join(root, "LICENSE"), "utf8"), "MIT License\n")
      assert.equal(readFileSync(join(root, "THIRD_PARTY_LICENSES.txt"), "utf8"), "tui\n")
      if (process.platform !== "win32") {
        assert.equal(statSync(join(root, target.executable)).mode & 0o111, 0o111)
      }
    })
  }

  test("has a checksum beside it, and leaves nothing else", () => {
    const archive = pack(other, "program")
    const file = `postuisql-1.2.3-${other.name}.tar.gz`
    assert.deepEqual(readdirSync(join(archive, "..")).sort(), [file, `${file}.sha256`])
    const sum = createHash("sha256").update(readFileSync(archive)).digest("hex")
    assert.equal(readFileSync(`${archive}.sha256`, "utf8"), `${sum}  ${file}\n`)
  })

  const onlyLinux = { skip: process.platform !== "linux" }
  test("of Windows is refused where tar cannot write zip files", onlyLinux, () => {
    const windows = targets.find((target) => target.extension === ".zip")
    assert.ok(windows)
    assert.throws(() => pack(windows, "program"), /Package windows-x64 on Windows or macOS/)
  })
})

describe("checking an archive", () => {
  // A shell script cannot stand in for an executable on Windows.
  const skip = process.platform === "win32" || host === undefined

  test("runs the executable on its own system", { skip }, () => {
    assert.ok(host)
    const archive = pack(host, '#!/bin/sh\n[ "$1" = --version ] && echo 1.2.3\n')
    assert.equal(checkArchive(archive, host, "1.2.3"), true)
  })

  test("refuses an executable that prints another version or fails", { skip }, () => {
    assert.ok(host)
    for (const script of ["#!/bin/sh\necho 1.2.2\n", "#!/bin/sh\necho 1.2.3\nexit 1\n"]) {
      const archive = pack(host, script)
      assert.throws(() => checkArchive(archive, host, "1.2.3"), /does not print its version/)
    }
  })

  test("says that a cross-built executable was not run", () => {
    const archive = pack(other, "#!/bin/sh\necho 1.2.3\n")
    assert.equal(checkArchive(archive, other, "1.2.3"), false)
  })
})

test("each third-party licence is under the name of its project", () => {
  const text = joinLicenses([
    { name: "tui", text: "Apache\n" },
    { name: "zlib", text: "\nZlib" },
  ])
  assert.match(text, /=\ntui\n=+\n\nApache\n\n=+\nzlib\n=+\n\nZlib\n$/)
})

test("the workflow packages every target, and uploads the archives and the npm packages", () => {
  const workflow = readFileSync(
    new URL("../.github/workflows/binaries.yml", import.meta.url),
    "utf8",
  )
  const built = [...workflow.matchAll(/- target: (.*)/g)].map(([, name]) => name)
  assert.deepEqual(built.sort(), targets.map((target) => target.name).sort())
  assert.match(workflow, /run: npm run package \$\{\{ matrix\.target \}\}/)
  assert.match(workflow, /path: dist\/release\/\*/)
  assert.match(workflow, /name: npm-\$\{\{ matrix\.target \}\}\n {10}path: dist\/npm\/\*\.tgz/)
})
