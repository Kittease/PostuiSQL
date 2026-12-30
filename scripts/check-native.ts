// Checks that every module under src/ compiles to native code: node scripts/check-native.ts
//
// scriptc skips code that the entry does not use, so a module nobody imports yet, or a function
// nobody calls yet, passes a normal build. This writes an entry that uses every export, then runs
// `scriptc coverage`, which also analyses what stays unused, and builds the same entry.
import { spawn } from "node:child_process"
import { globSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, relative, resolve, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { describeCrash, type Finding, findSelfArrays, isRefused } from "./native-findings.ts"
import { nativeCheckBinaryPath } from "./paths.ts"

const entry = join("dist", "native-check.ts")

function describe(finding: Finding): string {
  const { file, line, column, code, scope, message, hint } = finding
  const label = isRefused(finding) ? "refused" : "note"
  const deferred = scope === "deferred" ? " (compiles, but throws when this line runs)" : ""
  const place = `${relative(process.cwd(), file)}:${line}:${column}`
  return `${place} - ${label} ${code}: ${message}${deferred}${hint ? `\n  hint: ${hint}` : ""}`
}

/** Writes a program that uses every export of every given module. */
async function writeEntry(modules: string[]): Promise<void> {
  const imports: string[] = []
  const uses: string[] = []
  for (const [index, file] of modules.entries()) {
    if (file === "src/main.ts") {
      // Loading it here would start the app. It exports nothing: importing it is using it.
      imports.push(`import "../${file}"`)
      continue
    }
    imports.push(`import * as m${index} from "../${file}"`)
    for (const name of Object.keys(await import(pathToFileURL(resolve(file)).href))) {
      uses.push(`void m${index}.${name}`)
    }
  }
  mkdirSync("dist", { recursive: true })
  writeFileSync(entry, `${[...imports, ...uses].join("\n")}\n`)
}

function node(args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      stdout += text
    })
    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      stderr += text
    })
    child.on("error", fail)
    child.on("close", (status) => done({ status, stdout, stderr }))
  })
}

function parseFindings(report: string): Finding[] | undefined {
  try {
    const { diagnostics } = JSON.parse(report)
    return Array.isArray(diagnostics) ? diagnostics : undefined
  } catch {
    return undefined
  }
}

const modules = globSync("src/**/*.ts")
  .filter((file) => !file.endsWith(".test.ts"))
  .map((file) => file.split(sep).join("/"))
  .sort()
if (modules.length === 0) {
  console.error("Native check failed: no module found under src/. Run it from the repository root.")
  process.exit(1)
}
const selfArrays = modules.flatMap((file) =>
  findSelfArrays(readFileSync(file, "utf8")).map(({ name, line }) => `${file}:${line} - ${name}`),
)
if (selfArrays.length > 0) {
  console.error(`${selfArrays.join("\n")}\n`)
  console.error(
    'Native check failed: scriptc crashes on Windows on a type that is an array of itself. Put the array in a class or an interface. See "Native check" in CLAUDE.md.',
  )
  process.exit(1)
}
await writeEntry(modules)
const scriptc = fileURLToPath(import.meta.resolve("scriptc/launcher.mjs"))
const build = fileURLToPath(new URL("build.ts", import.meta.url))
const [coverage, built] = await Promise.all([
  node([scriptc, "coverage", entry, "--node-islands=off", "--print=diagnostics"]),
  node([build, entry, nativeCheckBinaryPath]),
])

const findings = parseFindings(coverage.stdout)
if (!findings) {
  console.error(`scriptc gave no report on ${entry}:\n${coverage.stdout}${coverage.stderr}`)
  console.error(describeCrash(coverage.status) ?? "")
  process.exit(1)
}
for (const finding of findings) {
  console.error(`${describe(finding)}\n`)
}
const refused = findings.filter(isRefused).length
if (refused > 0) {
  console.error(`Native check failed: ${refused} to fix. See "Native check" in CLAUDE.md.`)
  process.exit(1)
}
if (coverage.status !== 0 || built.status !== 0) {
  console.error(`${coverage.stderr}${built.stdout}${built.stderr}`)
  console.error(`Native check failed: ${entry}, which uses every module, does not build.`)
  process.exit(1)
}
console.log(`Native check passed: ${modules.length} modules compile to native code.`)
// A module may have left a timer or a handle open when it was loaded.
process.exit(0)
