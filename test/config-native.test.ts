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
    const home = join(directory, name)
    rmSync(home, { recursive: true, force: true })
    mkdirSync(join(home, "shop", ".postuisql"), { recursive: true })
    return { cwd: join(home, "shop"), env: { ...process.env, HOME: home, USERPROFILE: home } }
  },
})
