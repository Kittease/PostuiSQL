import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { basename, delimiter, join } from "node:path"
import { after, before, describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { createArchive, type Target, targets } from "../scripts/archive.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const windows = process.platform === "win32"
// The scripts print real paths, and the temporary directory of macOS is behind a link.
const directory = realpathSync.native(mkdtempSync(join(tmpdir(), "postuisql-install-")))
after(() => rmSync(directory, { recursive: true, force: true }))

/** The files of each release, by version, as GitHub serves them. */
const releases = new Map<string, Map<string, Buffer>>()
/** The version that /latest redirects to, or null when there is no final release. */
let latest: string | null = "1.2.3"

const server = createServer((request, response) => {
  const path = request.url ?? ""
  if (path === "/releases/latest") {
    response.writeHead(302, {
      location: latest === null ? "/releases" : `/releases/tag/v${latest}`,
    })
    response.end()
    return
  }
  if (path === "/releases" || path.startsWith("/releases/tag/")) {
    response.end("a page")
    return
  }
  const [, version = "", file = ""] = /^\/releases\/download\/v([^/]+)\/(.+)$/.exec(path) ?? []
  const content = releases.get(version)?.get(file)
  response.writeHead(content === undefined ? 404 : 200)
  response.end(content)
})
let url = ""
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/releases`
})
after(() => server.close())

/** Adds the archive of a target to the release of a version, with a program as its executable. */
function publish(target: Target, version: string, program: string): Map<string, Buffer> {
  const work = mkdtempSync(join(directory, "pack-"))
  writeFileSync(join(work, "LICENSE"), "MIT License\n")
  const content = {
    executable: program,
    license: join(work, "LICENSE"),
    thirdPartyLicenses: "tui\n",
  }
  const archive = createArchive(target, version, content, join(work, "release"))
  const files = releases.get(version) ?? new Map<string, Buffer>()
  releases.set(version, files)
  for (const file of [archive, `${archive}.sha256`]) {
    files.set(basename(file), readFileSync(file))
  }
  return files
}

/** Writes a program that runs on this system: a shell script, or on Windows a copy of curl. */
function program(version: string, status = 0): string {
  const path = join(mkdtempSync(join(directory, "program-")), "program")
  if (windows) {
    if (status === 0) {
      cpSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "curl.exe"), path)
    } else {
      writeFileSync(path, "not a program")
    }
  } else {
    writeFileSync(path, `#!/bin/sh\necho ${version}\nexit ${status}\n`, { mode: 0o755 })
  }
  return path
}

/** Runs a command without blocking the server. */
async function run(command: string, args: string[], env: NodeJS.ProcessEnv) {
  const child = spawn(command, args, { cwd: directory, env, stdio: ["ignore", "pipe", "pipe"] })
  let stdout = ""
  let stderr = ""
  child.stdout.setEncoding("utf8").on("data", (text: string) => {
    stdout += text
  })
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    stderr += text
  })
  const status = await new Promise<number | null>((resolve, reject) => {
    child.on("error", reject)
    child.on("close", resolve)
  })
  return { status, stdout, stderr }
}

describe("install.sh", { skip: windows && "install.ps1 is for Windows" }, () => {
  const script = join(root, "install.sh")

  /** A new home, with a stand-in for uname that names the given system. */
  function machine(system: string, architecture: string, translated = false) {
    const home = mkdtempSync(join(directory, "home-"))
    const commands = join(home, "commands")
    const temporary = join(home, "tmp")
    mkdirSync(commands)
    mkdirSync(temporary)
    const uname = `#!/bin/sh\n[ "$1" = -s ] && echo ${system} || echo ${architecture}\n`
    writeFileSync(join(commands, "uname"), uname, { mode: 0o755 })
    const sysctl = `#!/bin/sh\n${translated ? "echo 1" : "exit 1"}\n`
    writeFileSync(join(commands, "sysctl"), sysctl, { mode: 0o755 })
    const bin = join(home, ".local", "bin")
    const env = {
      PATH: [commands, process.env.PATH].join(delimiter),
      HOME: home,
      TMPDIR: temporary,
      SHELL: "/bin/zsh",
      POSTUISQL_RELEASES_URL: url,
    }
    const install = async (more: NodeJS.ProcessEnv = {}) => {
      const result = await run("/bin/sh", [script], { ...env, ...more })
      assert.deepEqual(readdirSync(temporary), [], "the temporary files are removed")
      return result
    }
    return { bin, env, installed: join(bin, "postuisql"), install }
  }

  const unix = targets.filter((target) => target.platform !== "win32")
  before(() => {
    for (const target of unix) {
      publish(target, "1.2.3", program(`1.2.3 ${target.name}`))
      publish(target, "2.0.0-rc.1", program(`2.0.0-rc.1 ${target.name}`))
    }
  })

  const names = [
    ["Darwin", "arm64", "macos-arm64"],
    ["Darwin", "x86_64", "macos-x64"],
    ["Linux", "x86_64", "linux-x64"],
    ["Linux", "aarch64", "linux-arm64"],
  ] as const

  test("knows every target but Windows", () => {
    assert.deepEqual(names.map(([, , name]) => name).sort(), unix.map((each) => each.name).sort())
  })

  for (const [system, architecture, name] of names) {
    test(`installs the latest release on ${system} ${architecture}`, async () => {
      const { bin, installed, install } = machine(system, architecture)
      const { status, stdout, stderr } = await install()
      assert.equal(status, 0, stderr)
      assert.equal(stderr, "")
      assert.deepEqual(readdirSync(bin), ["postuisql"])
      assert.equal(statSync(installed).mode & 0o777, 0o755)
      assert.equal(spawnSync(installed, { encoding: "utf8" }).stdout, `1.2.3 ${name}\n`)
      assert.match(stdout, new RegExp(`^Downloading PostuiSQL 1\\.2\\.3 for ${name}\n`))
      assert.ok(stdout.includes(`\nInstalled ${installed}\n`))
    })
  }

  test("installs the arm64 binary from a shell that runs under Rosetta", async () => {
    const { install } = machine("Darwin", "x86_64", true)
    assert.match((await install()).stdout, /for macos-arm64\n/)
  })

  test("installs the version asked for, in the directory asked for", async () => {
    const { bin, install } = machine("Linux", "x86_64")
    for (const version of ["2.0.0-rc.1", "v2.0.0-rc.1"]) {
      const target = mkdtempSync(join(directory, "my programs-"))
      const more = { POSTUISQL_VERSION: version, POSTUISQL_INSTALL_DIR: target }
      const { status, stderr } = await install(more)
      assert.equal(status, 0, stderr)
      const { stdout } = spawnSync(join(target, "postuisql"), { encoding: "utf8" })
      assert.equal(stdout, "2.0.0-rc.1 linux-x64\n")
    }
    assert.equal(existsSync(bin), false)
  })

  test("says how to add the directory to PATH, for each shell", async () => {
    const { bin, install } = machine("Darwin", "arm64")
    const line = `echo 'export PATH="${bin}:$PATH"' >> ~/`
    for (const [shell, command] of [
      ["/bin/zsh", `${line}.zshrc`],
      ["/bin/bash", `${line}.bash_profile`],
      ["/usr/bin/fish", `fish_add_path '${bin}'`],
      ["/bin/dash", `${line}.profile`],
    ]) {
      const { stdout } = await install({ SHELL: shell })
      assert.ok(
        stdout.endsWith(
          `${bin} is not in your PATH. To add it, run this command, then open a new terminal:\n  ${command}\n`,
        ),
        stdout,
      )
    }
    const linux = machine("Linux", "x86_64")
    assert.match((await linux.install({ SHELL: "/bin/bash" })).stdout, />> ~\/\.bashrc\n$/)
  })

  test("gives no PATH advice when it is not needed, and names a copy that comes first", async () => {
    const { bin, env, install } = machine("Darwin", "arm64")
    const path = [env.PATH, bin].join(delimiter)
    assert.match((await install({ PATH: path })).stdout, /\nRun postuisql --help to start\.\n$/)

    const first = mkdtempSync(join(directory, "first-"))
    cpSync(program("0.9.0"), join(first, "postuisql"))
    const { stdout } = await install({ PATH: [first, path].join(delimiter) })
    assert.ok(stdout.includes(`still runs ${join(first, "postuisql")}, which comes first`), stdout)
  })

  /** Installs over an earlier version, and checks that it fails and leaves that version alone. */
  async function refuses(
    on: ReturnType<typeof machine>,
    message: RegExp,
    more: NodeJS.ProcessEnv = {},
  ) {
    mkdirSync(on.bin, { recursive: true })
    writeFileSync(on.installed, "earlier version")
    const { status, stderr } = await on.install(more)
    assert.equal(status, 1)
    assert.match(stderr, /PostuiSQL was not installed\. /)
    assert.match(stderr, message)
    assert.deepEqual(readdirSync(on.bin), ["postuisql"])
    assert.equal(readFileSync(on.installed, "utf8"), "earlier version")
  }

  test("replaces an earlier version", async () => {
    const { bin, installed, install } = machine("Linux", "aarch64")
    mkdirSync(bin, { recursive: true })
    writeFileSync(installed, "earlier version")
    assert.equal((await install()).status, 0)
    assert.match(readFileSync(installed, "utf8"), /echo 1\.2\.3 linux-arm64/)
  })

  test("aborts when the checksum is wrong or missing", async () => {
    const [target] = unix
    assert.ok(target)
    const file = `postuisql-3.0.0-${target.name}.tar.gz`
    const version = { POSTUISQL_VERSION: "3.0.0" }

    const files = publish(target, "3.0.0", program("3.0.0"))
    const sum = files.get(`${file}.sha256`) ?? Buffer.alloc(0)
    files.set(file, Buffer.concat([files.get(file) ?? Buffer.alloc(0), Buffer.from("x")]))
    const wrong = new RegExp(
      `checksum of ${file} is wrong: expected ${sum.toString().slice(0, 64)}`,
    )
    await refuses(machine("Darwin", "arm64"), wrong, version)

    files.set(`${file}.sha256`, Buffer.from(""))
    await refuses(machine("Darwin", "arm64"), /is wrong: expected one, found none/, version)

    files.delete(`${file}.sha256`)
    await refuses(machine("Darwin", "arm64"), /Could not download \S+\.sha256\./, version)
  })

  test("names a system or an architecture without a binary", async () => {
    await refuses(
      machine("Linux", "riscv64"),
      /no binary for the riscv64 architecture, only for x64/,
    )
    await refuses(machine("Darwin", "ppc"), /no binary for the ppc architecture/)
    await refuses(machine("FreeBSD", "amd64"), /no binary for FreeBSD, only for macOS, Linux/)
    await refuses(machine("MINGW64_NT-10.0", "x86_64"), /On Windows, run install\.ps1/)
  })

  test("says what to do when the release cannot be found", async () => {
    const on = machine("Darwin", "arm64")
    await refuses(on, /Check that \S+ has version 9\.9\.9/, { POSTUISQL_VERSION: "9.9.9" })
    const closed = "http://127.0.0.1:1/releases"
    await refuses(on, /Could not reach \S+:1\/releases\./, { POSTUISQL_RELEASES_URL: closed })
    latest = null
    try {
      await refuses(on, /There is no final release yet\. .* set POSTUISQL_VERSION/)
    } finally {
      latest = "1.2.3"
    }
  })

  test("does not install a binary that does not start on this system", async () => {
    for (const target of unix) {
      publish(target, "4.0.0", program("GLIBC_2.31 not found", 1))
    }
    const version = { POSTUISQL_VERSION: "4.0.0" }
    const linux = /does not start on this system: GLIBC_2\.31 not found\. It needs glibc 2\.31/
    await refuses(machine("Linux", "x86_64"), linux, version)
    await refuses(machine("Darwin", "arm64"), /It needs macOS 14 or later/, version)
  })
})

/** The PowerShell versions of this machine. Windows has 5.1 as powershell, and often 7 as pwsh. */
const shells = (windows ? ["powershell", "pwsh"] : ["pwsh"]).filter(
  (shell) => spawnSync(shell, ["-NoProfile", "-Command", "exit 0"]).status === 0,
)
// The archive is a zip file, which the tar of Linux cannot write.
const noShell = shells.length === 0 && "PowerShell is not installed"
const skip = process.platform === "linux" ? "The tar of Linux cannot write zip files" : noShell

describe("install.ps1", { skip }, () => {
  const target = targets.find((each) => each.platform === "win32")
  assert.ok(target)
  before(() => {
    publish(target, "1.2.3", program("1.2.3"))
    publish(target, "2.0.0-rc.1", program("2.0.0-rc.1"))
  })

  for (const shell of shells) {
    describe(`with ${shell}`, () => {
      /** Runs the script as the documented command does, in a session that goes on after it. */
      async function install(more: NodeJS.ProcessEnv = {}) {
        const home = mkdtempSync(join(directory, "windows-"))
        const temporary = join(home, "tmp")
        mkdirSync(temporary)
        const file = join(root, "install.ps1").replaceAll("'", "''")
        const command = `try { Get-Content -Raw '${file}' | Invoke-Expression } catch { "FAILED $_" }; "$ErrorActionPreference"`
        const { stdout, stderr } = await run(shell, ["-NoProfile", "-Command", command], {
          ...process.env,
          // Set by PowerShell 7 when the tests start from it, and wrong for Windows PowerShell.
          PSModulePath: undefined,
          TEMP: temporary,
          TMP: temporary,
          TMPDIR: temporary,
          PROCESSOR_ARCHITECTURE: "AMD64",
          // Not empty: Windows would give its value to PROCESSOR_ARCHITECTURE.
          PROCESSOR_ARCHITEW6432: undefined,
          LOCALAPPDATA: home,
          POSTUISQL_RELEASES_URL: url,
          ...more,
        })
        const left = readdirSync(temporary).filter((name) => name.startsWith("postuisql-"))
        assert.deepEqual(left, [], "the temporary files are removed")
        const lines = stdout.trimEnd().split(/\r?\n/)
        assert.equal(lines.pop(), "Continue", `the session keeps its preferences: ${stderr}`)
        const installed = join(home, "Programs", "PostuiSQL", "postuisql.exe")
        return { output: lines.join("\n"), installed }
      }

      async function refuses(message: RegExp, more: NodeJS.ProcessEnv = {}) {
        const { output, installed } = await install(more)
        assert.match(output, /FAILED PostuiSQL was not installed\. /)
        assert.match(output, message)
        assert.equal(existsSync(installed), false)
      }

      test("installs the latest release, and says how to add it to PATH", async () => {
        const { output, installed } = await install()
        assert.match(output, /^Downloading PostuiSQL 1\.2\.3 for windows-x64\n/)
        assert.ok(output.includes(`\nInstalled ${installed}\n`), output)
        assert.match(
          output,
          /is not in your PATH\. .*\n {2}\[Environment\]::Set.*PostuiSQL', 'User'\)$/,
        )
        assert.equal(spawnSync(installed, ["--version"]).status, 0)
      })

      test("installs the version asked for, in a directory of PATH, over another", async () => {
        const place = mkdtempSync(join(directory, "my programs-"))
        writeFileSync(join(place, "postuisql.exe"), "earlier version", { mode: 0o755 })
        const { output } = await install({
          POSTUISQL_VERSION: "v2.0.0-rc.1",
          POSTUISQL_INSTALL_DIR: place,
          PATH: [place, process.env.PATH].join(delimiter),
        })
        assert.match(
          output,
          /^Downloading PostuiSQL 2\.0\.0-rc\.1 .*\nRun postuisql --help to start\.$/s,
        )
        assert.equal(spawnSync(join(place, "postuisql.exe"), ["--version"]).status, 0)
      })

      test("aborts when the checksum is wrong or missing", async () => {
        const file = "postuisql-3.0.0-windows-x64.zip"
        const files = publish(target, "3.0.0", program("3.0.0"))
        files.set(file, Buffer.concat([files.get(file) ?? Buffer.alloc(0), Buffer.from("x")]))
        const version = { POSTUISQL_VERSION: "3.0.0" }
        await refuses(/The checksum of postuisql-3\.0\.0-windows-x64\.zip is wrong/, version)
        files.set(`${file}.sha256`, Buffer.from(""))
        await refuses(/is wrong: expected ''/, version)
        files.delete(`${file}.sha256`)
        await refuses(/Could not download \S+\.sha256 /, version)
      })

      test("names an architecture without a binary", async () => {
        const arm = { PROCESSOR_ARCHITECTURE: "ARM64" }
        await refuses(/no Windows binary for the 'ARM64' architecture, only for x64/, arm)
      })

      const unnamed = { skip: !windows && "Only Windows has a registry" }
      test("finds the architecture when the environment does not name it", unnamed, async () => {
        const { output } = await install({ PROCESSOR_ARCHITECTURE: undefined })
        assert.match(output, /^Downloading PostuiSQL 1\.2\.3 for windows-x64\n/)
      })

      test("says what to do when the release cannot be found", async () => {
        await refuses(/has version 9\.9\.9, and your connection/, { POSTUISQL_VERSION: "9.9.9" })
        const closed = "http://127.0.0.1:1/releases"
        await refuses(/Could not reach \S+:1\/releases /, { POSTUISQL_RELEASES_URL: closed })
        latest = null
        try {
          await refuses(/There is no final release yet\. .* set POSTUISQL_VERSION/)
        } finally {
          latest = "1.2.3"
        }
      })

      test("does not install a binary that does not start", async () => {
        publish(target, "4.0.0", program("4.0.0", 1))
        await refuses(/It does not start on this system: /, { POSTUISQL_VERSION: "4.0.0" })
      })
    })
  }
})

test("install.ps1 has only the characters that every PowerShell reads the same way", () => {
  assert.match(readFileSync(join(root, "install.ps1"), "utf8"), /^[\n -~]*$/)
})

test("CI lints both scripts", () => {
  const workflow = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")
  assert.match(workflow, /run: shellcheck install\.sh\n/)
  assert.match(workflow, /run: Invoke-ScriptAnalyzer -Path install\.ps1 -EnableExit\n/)
})
