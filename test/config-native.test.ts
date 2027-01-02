// Proves that the configuration code compiles without Node islands and works the same once native.
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { after } from "node:test"
import { compareNatively } from "./helpers/native-programs.ts"

const directory = realpathSync(mkdtempSync(join(tmpdir(), "postuisql-")))
after(() => rmSync(directory, { recursive: true, force: true }))

// Both runs see the same paths: a repository inside a home directory, without user files yet.
compareNatively("config", {
  where: (name, executable) => {
    const top = join(directory, name)
    rmSync(top, { recursive: true, force: true })
    const [home, project] =
      name === "accents" || name.endsWith("backups")
        ? [join(top, "José 漢🐘"), "épicerie 漢🐘"]
        : [top, "shop"]
    mkdirSync(join(home, project, ".postuisql"), { recursive: true })
    const env = { ...process.env, HOME: home, USERPROFILE: home }
    const cwd = join(home, project)
    if (name === "postgresql-backups") {
      return { cwd, env: withPostgresql(home, executable, env) }
    }
    return { cwd, env: name === "backups" ? withTools(home, executable, env) : env }
  },
})

const extension = process.platform === "win32" ? ".exe" : ""

/** The same environment with a folder before the others in PATH. */
function withPath(folder: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const others = Object.entries(env).filter(([name]) => name.toUpperCase() !== "PATH")
  return { ...Object.fromEntries(others), PATH: [folder, env.PATH ?? ""].join(delimiter) }
}

/** Puts the programs of `test/programs/config/postgresql-backups.ts` in PATH, as `withTools` does. */
function withPostgresql(
  home: string,
  executable: string,
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const folder = join(home, "programmes é")
  mkdirSync(folder, { recursive: true })
  for (const name of ["pg_dump", "pg_restore"]) {
    copyFileSync(executable, join(folder, `${name}${extension}`))
  }
  return { ...withPath(folder, env), PGOPTIONS: "-c role=nobody", PGSERVICE: "of-the-user" }
}

/**
 * Puts the program that makes the backups of `test/programs/config/backups.ts` in PATH, too old, and in
 * usual folders. It is the executable of the suite: no script runs in the same way on every system.
 */
function withTools(home: string, executable: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const inPath = join(home, "programmes é", "16", "bin")
  const usual = ["9", "17", "18"].map((version) => join(home, "usuels é", version, "bin"))
  for (const folder of [inPath, ...usual]) {
    mkdirSync(folder, { recursive: true })
    copyFileSync(executable, join(folder, `dump-tool${extension}`))
  }
  return { ...withPath(inPath, env), TOOL_OPTIONS: "--of-the-user" }
}
