// Proves that the configuration code compiles without Node islands and works the same once native.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after } from "node:test"
import { compareNatively } from "./helpers/native-programs.ts"

const directory = realpathSync(mkdtempSync(join(tmpdir(), "postuisql-")))
after(() => rmSync(directory, { recursive: true, force: true }))

// Both runs see the same paths: a repository inside a home directory, without user files yet.
compareNatively("config", {
  where: (name) => {
    const top = join(directory, name)
    rmSync(top, { recursive: true, force: true })
    const [home, project] =
      name === "accents" ? [join(top, "José 漢🐘"), "épicerie 漢🐘"] : [top, "shop"]
    mkdirSync(join(home, project, ".postuisql"), { recursive: true })
    return { cwd: join(home, project), env: { ...process.env, HOME: home, USERPROFILE: home } }
  },
})
