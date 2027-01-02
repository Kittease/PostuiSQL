// Builds the executable of one target and packs it for distribution: npm run package [target]
//
// Writes dist/release/postuisql-<version>-<os>-<arch>.tar.gz (.zip for Windows) and its checksum,
// and in dist/npm the npm packages: @postuisql/cli, and the one that holds the executable of the target.
// Then extracts and installs them as a user would, and runs them. An executable runs only when this
// machine is the system of the target.
// The default target is this machine. Another one needs zig and its scriptc runtime package.
import { spawnSync } from "node:child_process"
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs"
import { basename, join } from "node:path"
import { fileURLToPath } from "node:url"
import manifest from "../package.json" with { type: "json" }
import {
  type ArchiveContent,
  checkArchive,
  createArchive,
  isHost,
  joinLicenses,
  type Target,
  targets,
} from "./archive.ts"
import { checkPackages, createMainPackage, createTargetPackage } from "./npm-packages.ts"
import { foldersIn } from "./source-names.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const release = join("dist", "release")
const npmPackages = join("dist", "npm")

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

function findTarget(name: string | undefined): Target {
  const target = targets.find((each) => (name === undefined ? isHost(each) : each.name === name))
  const known = targets.map((each) => each.name).join(", ")
  return target ?? fail(`No target for ${name ?? "this machine"}. Give one of: ${known}.`)
}

/** The licences of what scriptc links into the executable, and of tui. */
function thirdPartyLicenses(target: Target): string {
  const modules = "node_modules"
  const licenses = join(modules, target.runtime, "artifacts", "licenses")
  if (!existsSync(licenses)) {
    const { version } = JSON.parse(readFileSync(join(modules, "scriptc", "package.json"), "utf8"))
    fail(
      `${target.runtime} is not installed. Run npm install --no-save ${target.runtime}@${version} and try again.`,
    )
  }
  return joinLicenses([
    { name: "tui", text: readFileSync(join(modules, "tui", "LICENSE"), "utf8") },
    ...readdirSync(licenses)
      .sort()
      .map((file) => ({
        name: basename(file, ".txt"),
        text: readFileSync(join(licenses, file), "utf8"),
      })),
  ])
}

process.chdir(root)
const target = findTarget(process.argv[2])
const licenses = thirdPartyLicenses(target)
const executable = join("dist", "targets", target.name, target.executable)
const build = spawnSync(process.execPath, ["scripts/build.ts", "src/main.ts", executable], {
  stdio: "inherit",
  env: { ...process.env, SCRIPTC_TARGET: target.triple },
})
if (build.status !== 0) {
  fail(`PostuiSQL does not build for ${target.name}. See the errors above.`)
}
const folders = foldersIn(executable, process.cwd())
if (folders.length > 0) {
  fail(
    `${executable} names folders of this machine, which its users must not see: ${folders.join(", ")}. See scripts/source-names.ts.`,
  )
}

mkdirSync(release, { recursive: true })
const content: ArchiveContent = { executable, license: "LICENSE", thirdPartyLicenses: licenses }
const archive = createArchive(target, manifest.version, content, release)
const mainPackage = createMainPackage(manifest.version, npmPackages)
const targetPackage = createTargetPackage(target, manifest.version, content, npmPackages)

const ran = checkArchive(archive, target, manifest.version)
checkPackages(mainPackage, targetPackage, target, manifest.version)
const checked = ran ? "yes" : "NO, cross-built"
if (!ran) {
  const warning = `${basename(archive)} was cross-built on ${process.platform}-${process.arch} and has not been run.`
  console.warn(process.env.GITHUB_ACTIONS ? `::warning title=Not run::${warning}` : warning)
}

const executableSize = statSync(executable).size
const archiveSize = statSync(archive).size
console.log(
  `${archive}: executable ${executableSize} bytes, archive ${archiveSize} bytes, run here: ${checked}`,
)
for (const file of [mainPackage, targetPackage]) {
  console.log(`${file}: ${statSync(file).size} bytes`)
}
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `| Archive | Executable (bytes) | Archive (bytes) | Runs --version |\n| --- | --- | --- | --- |\n| ${basename(archive)} | ${executableSize} | ${archiveSize} | ${checked} |\n`,
  )
}
