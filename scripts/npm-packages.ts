// The npm packages: `@postuisql/cli`, which holds the program as JavaScript and the command that
// starts it, and one package for each target with its executable, which npm installs on that system
// only.
import { spawnSync } from "node:child_process"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import project from "../package.json" with { type: "json" }
import { type ArchiveContent, isHost, type Target, targets } from "./archive.ts"

const root = fileURLToPath(new URL("..", import.meta.url))

/** The name of the package that people install. Its command is `postuisql`. */
export const mainPackageName = "@postuisql/cli"

/** npm keeps a package with a scope private unless it is told otherwise. */
const publishConfig = { access: "public" }

/** The name of the package of a target. The command finds it from the names Node gives. */
export function packageName(target: Target): string {
  return `@postuisql/${target.platform}-${target.arch}`
}

function run(command: string, args: string[], cwd: string, env = process.env): void {
  const { status, stdout, stderr, error } = spawnSync(command, args, { cwd, env, encoding: "utf8" })
  if (error) {
    throw new Error(`Could not start ${command}: ${error.message}.`)
  }
  if (status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed:\n${stdout}${stderr}`)
  }
}

/** The program and the arguments that start npm. */
export function npmCall(args: string[]): { command: string; args: string[] } {
  // Node cannot start the npm.cmd of Windows. npm tells the scripts it runs where its own code is.
  const cli = process.env.npm_execpath
  return cli === undefined
    ? { command: "npm", args }
    : { command: process.execPath, args: [cli, ...args] }
}

/**
 * Runs npm in a directory, with an empty cache and without the configuration of the user. Even
 * offline, npm would otherwise install the published packages that the cache of the machine holds.
 */
function npm(args: string[], cwd: string): void {
  const own = mkdtempSync(join(tmpdir(), "postuisql-npm-own-"))
  try {
    const call = npmCall([
      ...args,
      ...["--cache", join(own, "cache")],
      // npm accepts that these two files do not exist.
      ...["--userconfig", join(own, "user-npmrc")],
      ...["--globalconfig", join(own, "global-npmrc")],
    ])
    // An npm script receives the configuration of the user in these variables.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !/^npm_config_/i.test(name)),
    )
    run(call.command, call.args, cwd, env)
  } finally {
    rmSync(own, { recursive: true, force: true })
  }
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

/** Fills a package in a temporary directory, packs it and returns the path of the .tgz file. */
function pack(
  name: string,
  version: string,
  directory: string,
  fill: (staging: string) => void,
): string {
  const staging = mkdtempSync(join(tmpdir(), "postuisql-npm-"))
  try {
    fill(staging)
    const destination = resolve(directory)
    mkdirSync(destination, { recursive: true })
    npm(["pack", "--ignore-scripts", "--pack-destination", destination], staging)
    // npm writes @postuisql/cli in postuisql-cli-<version>.tgz.
    return join(destination, `${name.replace("@", "").replace("/", "-")}-${version}.tgz`)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

/** Writes the package of a target in a directory. Returns the path of its .tgz file. */
export function createTargetPackage(
  target: Target,
  version: string,
  content: ArchiveContent,
  directory: string,
): string {
  const name = packageName(target)
  return pack(name, version, directory, (staging) => {
    writeJson(join(staging, "package.json"), {
      name,
      version,
      description: `The executable of PostuiSQL for ${target.name}. Install ${mainPackageName} instead.`,
      license: project.license,
      repository: project.repository,
      publishConfig,
      os: [target.platform],
      cpu: [target.arch],
      // Not installed on Alpine, where the executable does not start.
      ...(target.platform === "linux" ? { libc: ["glibc"] } : {}),
      // Yarn would otherwise keep the executable inside a zip file.
      preferUnplugged: true,
    })
    cpSync(content.executable, join(staging, target.executable))
    cpSync(content.license, join(staging, "LICENSE"))
    writeFileSync(join(staging, "THIRD_PARTY_LICENSES.txt"), content.thirdPartyLicenses)
  })
}

/**
 * Copies tui in the package. As a normal dependency it would bring scriptc, a compiler of more than
 * 400 MB that the program does not use.
 */
function bundleTui(destination: string): string {
  const source = join(root, "node_modules", "tui")
  const manifest = JSON.parse(readFileSync(join(source, "package.json"), "utf8"))
  mkdirSync(destination, { recursive: true })
  cpSync(join(source, "LICENSE"), join(destination, "LICENSE"))
  cpSync(join(source, "dist"), join(destination, "dist"), {
    recursive: true,
    filter: (path) => !path.endsWith(".d.ts"),
  })
  writeJson(join(destination, "package.json"), {
    "//": "Modified by PostuiSQL: only the files that run on Node, without the dependency on scriptc.",
    name: manifest.name,
    version: manifest.version,
    description: manifest.description,
    license: manifest.license,
    author: manifest.author,
    repository: manifest.repository,
    type: manifest.type,
    exports: manifest.exports,
  })
  return manifest.version
}

/**
 * Turns the files of a TypeScript project into JavaScript, in an empty directory. tsc changes the
 * imports of `./a.ts` into `./a.js`, but not the module that the program starts as another process,
 * which `new URL("./a.ts", import.meta.url)` names: this does.
 */
export function compileProject(project: string, directory: string): void {
  const tsc = join(root, "node_modules", "typescript", "bin", "tsc")
  run(process.execPath, [tsc, "--project", project, "--outDir", directory], root)
  for (const name of readdirSync(directory, { recursive: true, encoding: "utf8" })) {
    if (!name.endsWith(".js")) {
      continue
    }
    const file = join(directory, name)
    const source = readFileSync(file, "utf8")
    const compiled = source.replace(
      /new URL\("(\.[^"]*)\.ts", import\.meta\.url\)/g,
      (_, started: string) => {
        if (!existsSync(join(dirname(file), `${started}.js`))) {
          throw new Error(
            `${name} starts ${started}.ts, which is not in the package. Import a type from it, so that it is compiled too.`,
          )
        }
        return `new URL("${started}.js", import.meta.url)`
      },
    )
    if (compiled !== source) {
      writeFileSync(file, compiled)
    }
  }
}

/** Writes the `@postuisql/cli` package in a directory. Returns the path of its .tgz file. */
export function createMainPackage(version: string, directory: string): string {
  return pack(mainPackageName, version, directory, (staging) => {
    compileProject("tsconfig.npm.json", staging)
    const tui = bundleTui(join(staging, "node_modules", "tui"))
    // Replaces the copy that tsc makes, because the program reads its version there.
    writeJson(join(staging, "package.json"), {
      name: mainPackageName,
      version,
      description: project.description,
      keywords: ["postgresql", "postgres", "sql", "database", "client", "terminal", "tui", "vim"],
      license: project.license,
      repository: project.repository,
      publishConfig,
      type: "module",
      bin: { postuisql: "npm/postuisql.js" },
      // The first version that can start the executable. Without it, the command asks for Node 24.
      engines: { node: ">=22.15" },
      dependencies: { tui },
      bundleDependencies: ["tui"],
      optionalDependencies: Object.fromEntries(
        targets.map((target) => [packageName(target), version]),
      ),
    })
    cpSync(join(root, "LICENSE"), join(staging, "LICENSE"))
    cpSync(join(root, "npm", "README.md"), join(staging, "README.md"))
  })
}

/**
 * Installs .tgz files in an empty directory, without the network or the npm cache of the machine, and
 * returns the path of the installed command. The packages of the other targets are missing, as npm allows for optional ones.
 */
export function installPackages(files: readonly string[], directory: string): string {
  writeJson(join(directory, "package.json"), { private: true })
  npm(["install", "--offline", "--no-audit", "--no-fund", ...files], directory)
  return join(directory, "node_modules", mainPackageName, "npm", "postuisql.js")
}

function checkVersion(command: string, version: string, what: string): void {
  const { status, stdout, stderr, error } = spawnSync(process.execPath, [command, "--version"], {
    encoding: "utf8",
    timeout: 60_000,
  })
  if (error || status !== 0 || stdout !== `${version}\n`) {
    const reason = error?.message ?? `exit code ${status}, printed "${stdout}${stderr}"`
    throw new Error(`The npm package does not print its version with ${what}: ${reason}.`)
  }
}

/**
 * Installs the packages as a user would, and checks that the command prints the version with the
 * executable, then without it. Returns false, without running the executable, when this machine is
 * not the system of the target.
 */
export function checkPackages(
  main: string,
  ofTarget: string,
  target: Target,
  version: string,
): boolean {
  const directory = mkdtempSync(join(tmpdir(), "postuisql-npm-"))
  try {
    const sources = join(directory, "sources")
    mkdirSync(sources)
    checkVersion(installPackages([main], sources), version, "the sources")
    if (!isHost(target)) {
      return false
    }
    const native = join(directory, "native")
    mkdirSync(native)
    const command = installPackages([main, ofTarget], native)
    // Without the sources, only the executable can answer.
    rmSync(join(native, "node_modules", mainPackageName, "src"), { recursive: true })
    checkVersion(command, version, "the executable")
    return true
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}
