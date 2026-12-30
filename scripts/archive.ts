// The systems PostuiSQL is built for, and the archives it is distributed in.
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"

/** A system PostuiSQL is built for. */
export interface Target {
  /** The end of the archive name. */
  readonly name: string
  readonly platform: NodeJS.Platform
  readonly arch: NodeJS.Architecture
  /** What scriptc calls it, for SCRIPTC_TARGET. */
  readonly triple: string
  /** The package that holds the scriptc runtime linked into the executable. */
  readonly runtime: string
  readonly executable: string
  readonly extension: ".tar.gz" | ".zip"
}

/**
 * Every target. The Linux ones name the oldest glibc they start on, that of Debian 11 and Ubuntu
 * 20.04: without it the executable would need the glibc of the machine that built it.
 */
export const targets: readonly Target[] = [
  {
    name: "macos-arm64",
    platform: "darwin",
    arch: "arm64",
    triple: "aarch64-macos",
    runtime: "@scriptc/runtime-darwin-arm64",
    executable: "postuisql",
    extension: ".tar.gz",
  },
  {
    name: "macos-x64",
    platform: "darwin",
    arch: "x64",
    triple: "x86_64-macos",
    runtime: "@scriptc/runtime-darwin-x64",
    executable: "postuisql",
    extension: ".tar.gz",
  },
  {
    name: "linux-x64",
    platform: "linux",
    arch: "x64",
    triple: "x86_64-linux-gnu.2.31",
    runtime: "@scriptc/runtime-linux-x64-gnu",
    executable: "postuisql",
    extension: ".tar.gz",
  },
  {
    name: "linux-arm64",
    platform: "linux",
    arch: "arm64",
    triple: "aarch64-linux-gnu.2.31",
    runtime: "@scriptc/runtime-linux-arm64-gnu",
    executable: "postuisql",
    extension: ".tar.gz",
  },
  {
    name: "windows-x64",
    platform: "win32",
    arch: "x64",
    triple: "x86_64-windows-gnu",
    runtime: "@scriptc/runtime-win32-x64-msvc",
    executable: "postuisql.exe",
    extension: ".zip",
  },
]

/** Tells whether this machine is the system of a target, and so can run its executable. */
export function isHost(target: Target): boolean {
  return target.platform === process.platform && target.arch === process.arch
}

/** The name of an archive without its extension, also the one directory inside it. */
export function archiveName(version: string, target: Target): string {
  return `postuisql-${version}-${target.name}`
}

/** Joins license texts in one document, each under the name of what it covers. */
export function joinLicenses(licenses: readonly { name: string; text: string }[]): string {
  const rule = "=".repeat(80)
  const sections = licenses.map(({ name, text }) => `${rule}\n${name}\n${rule}\n\n${text.trim()}\n`)
  return `The postuisql executable contains code from the projects below.\n\n${sections.join("\n")}`
}

function tar(args: string[]): void {
  // On Windows, another tar can come first in PATH, and only that of the system writes zip files.
  const command =
    process.platform === "win32"
      ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
      : "tar"
  const { status, error } = spawnSync(command, args, {
    stdio: "inherit",
    // Keeps macOS from adding a ._ file for each file with extended attributes.
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  })
  if (error) {
    throw new Error(`Could not start ${command}: ${error.message}.`)
  }
  if (status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed. See the errors above.`)
  }
}

/** Options that keep the account and the file attributes of the build machine out of an archive. */
function anonymous(): string[] {
  if (process.platform === "linux") {
    return ["--owner=0", "--group=0", "--numeric-owner"]
  }
  const owner = ["--uid", "0", "--gid", "0", "--uname", "", "--gname", ""]
  return process.platform === "darwin" ? [...owner, "--no-xattrs"] : owner
}

/** What goes in an archive. */
export interface ArchiveContent {
  /** The path of the executable. */
  readonly executable: string
  /** The path of the licence of PostuiSQL. */
  readonly license: string
  /** The text of the licences of what the executable contains. */
  readonly thirdPartyLicenses: string
}

/**
 * Writes the archive of a target in a directory, with `<archive>.sha256` beside it in the format
 * of `shasum -c`. Returns the path of the archive.
 */
export function createArchive(
  target: Target,
  version: string,
  content: ArchiveContent,
  directory: string,
): string {
  if (target.extension === ".zip" && process.platform === "linux") {
    throw new Error(
      `The tar of Linux cannot write zip files. Package ${target.name} on Windows or macOS.`,
    )
  }
  const name = archiveName(version, target)
  const staging = resolve(directory, "staging")
  const root = join(staging, name)
  const archive = resolve(directory, `${name}${target.extension}`)
  rmSync(staging, { recursive: true, force: true })
  rmSync(archive, { force: true })
  mkdirSync(root, { recursive: true })
  cpSync(content.executable, join(root, target.executable))
  cpSync(content.license, join(root, "LICENSE"))
  writeFileSync(join(root, "THIRD_PARTY_LICENSES.txt"), content.thirdPartyLicenses)
  tar(["-a", ...anonymous(), "-cf", archive, "-C", staging, name])
  rmSync(staging, { recursive: true })

  const checksum = createHash("sha256").update(readFileSync(archive)).digest("hex")
  writeFileSync(`${archive}.sha256`, `${checksum}  ${basename(archive)}\n`)
  return archive
}

/** Extracts an archive in an existing directory. */
export function extractArchive(archive: string, directory: string): void {
  tar(["-xf", archive, "-C", directory])
}

/**
 * Extracts an archive as a user would, and checks that its executable prints the version. Returns
 * false, without running anything, when this machine is not the system of the target.
 */
export function checkArchive(archive: string, target: Target, version: string): boolean {
  if (!isHost(target)) {
    return false
  }
  const directory = mkdtempSync(join(tmpdir(), "postuisql-"))
  try {
    extractArchive(archive, directory)
    const executable = join(directory, archiveName(version, target), target.executable)
    const { status, stdout, stderr, error } = spawnSync(executable, ["--version"], {
      encoding: "utf8",
      timeout: 10_000,
    })
    if (error || status !== 0 || stdout !== `${version}\n`) {
      const reason = error?.message ?? `exit code ${status}, printed "${stdout}${stderr}"`
      throw new Error(`The executable of ${archive} does not print its version: ${reason}.`)
    }
    return true
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}
