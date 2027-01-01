import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { describe, test } from "node:test"
import {
  configLocations,
  expandHome,
  findRepositoryDirectory,
  type PathEnvironment,
  pathFromRepository,
  systemEnvironment,
  userDirectory,
} from "./paths.ts"

/** A Linux machine where only the given directories exist. */
function linux(cwd: string, directories: string[] = []): PathEnvironment {
  return {
    platform: "linux",
    env: { HOME: "/home/ada" },
    cwd,
    home: "/fallback",
    isDirectory: (path) => directories.includes(path),
    realPath: (path) => path,
  }
}

/** A Windows machine where only the given directories exist. */
function windows(cwd: string, directories: string[] = []): PathEnvironment {
  return {
    ...linux(cwd, directories),
    platform: "win32",
    env: { USERPROFILE: "C:\\Users\\Ada", HOME: "/home/ada" },
    home: "C:\\fallback",
  }
}

describe("user directory", () => {
  test("is in $HOME on Linux and macOS", () => {
    assert.equal(userDirectory(linux("/")), "/home/ada/.postuisql")
    assert.equal(userDirectory({ ...linux("/"), platform: "darwin" }), "/home/ada/.postuisql")
  })

  test("is in %USERPROFILE% on Windows, even when HOME is set", () => {
    assert.equal(userDirectory(windows("C:\\")), "C:\\Users\\Ada\\.postuisql")
  })

  test("falls back to the home of the system when the variable is missing or relative", () => {
    for (const HOME of [undefined, "", "ada"]) {
      assert.equal(userDirectory({ ...linux("/"), env: { HOME } }), "/fallback/.postuisql")
    }
    assert.equal(userDirectory({ ...windows("C:\\"), env: {} }), "C:\\fallback\\.postuisql")
  })
})

describe("a path that starts with ~", () => {
  test("starts from the home directory", () => {
    const expand = (path: string) => expandHome(linux("/"), path)
    assert.equal(expand("~"), "/home/ada")
    assert.equal(expand("~/a b/c.sql"), "/home/ada/a b/c.sql")
    assert.equal(expandHome(windows("C:\\"), "~\\out/a.csv"), "C:\\Users\\Ada\\out\\a.csv")
  })

  test("is not expanded when ~ is a part of a name", () => {
    for (const path of ["~ada/x", "~\\x", "/tmp/~/x", "./~", "a~", ""]) {
      assert.equal(expandHome(linux("/"), path), path)
    }
  })
})

describe("repository directory", () => {
  test("is the nearest .postuisql at or above the working directory", () => {
    const directories = ["/home/ada/shop/.postuisql", "/home/ada/shop/api/.postuisql"]
    const find = (cwd: string) => findRepositoryDirectory(linux(cwd, directories))
    assert.equal(find("/home/ada/shop"), "/home/ada/shop/.postuisql")
    assert.equal(find("/home/ada/shop/web/src"), "/home/ada/shop/.postuisql")
    assert.equal(find("/home/ada/shop/api/src"), "/home/ada/shop/api/.postuisql")
  })

  test("the search stops at the home directory", () => {
    const directories = ["/home/ada/.postuisql", "/home/.postuisql", "/.postuisql"]
    for (const cwd of ["/home/ada", "/home/ada/shop/src"]) {
      assert.equal(findRepositoryDirectory(linux(cwd, directories)), undefined)
    }
    // From anywhere else, the one of the home directory is not a repository either.
    assert.equal(findRepositoryDirectory(linux("/srv/shop", ["/home/ada/.postuisql"])), undefined)
  })

  test("the search stops at the filesystem root, which is included", () => {
    assert.equal(findRepositoryDirectory(linux("/srv/shop")), undefined)
    assert.equal(findRepositoryDirectory(linux("/srv/shop", ["/.postuisql"])), "/.postuisql")
  })

  test("Windows paths are searched up to the drive or the home directory, whatever its case", () => {
    const directories = ["C:\\Users\\Ada\\.postuisql", "D:\\work\\.postuisql"]
    const find = (cwd: string) => findRepositoryDirectory(windows(cwd, directories))
    assert.equal(find("D:\\work\\shop"), "D:\\work\\.postuisql")
    assert.equal(find("D:\\other"), undefined)
    assert.equal(find("c:\\users\\ada\\shop"), undefined)
  })

  test("the home directory is recognised through a symbolic link", (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "postuisql-")))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    mkdirSync(join(root, "real/.postuisql"), { recursive: true })
    mkdirSync(join(root, "real/shop"))
    symlinkSync(join(root, "real"), join(root, "home"), "junction")
    const link = join(root, "home")
    const environment = { ...systemEnvironment(), env: { HOME: link, USERPROFILE: link } }
    assert.equal(
      findRepositoryDirectory({ ...environment, cwd: join(root, "real/shop") }),
      undefined,
    )
  })
})

describe("locations", () => {
  test("without --project-dir the repository is searched for", () => {
    const directories = ["/srv/shop/.postuisql"]
    assert.deepEqual(configLocations(linux("/srv/shop/src", directories)), {
      user: "/home/ada/.postuisql",
      repo: "/srv/shop/.postuisql",
    })
  })

  test("without a .postuisql above, the one to create is in the working directory", () => {
    assert.equal(configLocations(linux("/srv/shop")).repo, "/srv/shop/.postuisql")
    assert.equal(configLocations(windows("D:\\shop")).repo, "D:\\shop\\.postuisql")
    assert.equal(configLocations(linux("/home/ada/shop")).repo, "/home/ada/shop/.postuisql")
  })

  test("the home directory has no repository scope to create", () => {
    assert.equal(configLocations(linux("/home/ada")).repo, undefined)
  })

  test("--project-dir replaces the search, relative to the working directory", () => {
    const environment = linux("/srv/shop", ["/srv/shop/.postuisql", "/srv/blog"])
    assert.equal(configLocations(environment, "../blog").repo, "/srv/blog/.postuisql")
    assert.equal(configLocations(environment, "/srv/blog/").repo, "/srv/blog/.postuisql")
  })

  test("--project-dir works with Windows paths", () => {
    const environment = windows("D:\\work\\shop", ["D:\\work\\blog"])
    assert.equal(configLocations(environment, "..\\blog").repo, "D:\\work\\blog\\.postuisql")
  })

  test("--project-dir on a directory that does not exist is refused", () => {
    assert.throws(() => configLocations(linux("/srv"), "nope"), {
      message:
        "The project directory /srv/nope does not exist. Check the path given to --project-dir.",
    })
  })

  test("--project-dir on the home directory leaves only the user scope", () => {
    const environment = linux("/srv", ["/home/ada"])
    assert.equal(configLocations(environment, "/home/ada").repo, undefined)
  })
})

describe("the path of a file from .postuisql/", () => {
  test("is written for a file of the repository, and for no other", () => {
    const from = (file: string) =>
      pathFromRepository(linux("/"), "/home/ada/shop/.postuisql", `/home/ada/${file}`)
    assert.equal(from("shop/notes.db"), "../notes.db")
    assert.equal(from("shop/data/my notes é.db"), "../data/my notes é.db")
    assert.equal(from("shop/.postuisql/notes.db"), "notes.db")
    assert.equal(from("shop/..notes.db"), "../..notes.db")
    assert.equal(from("shop-2/notes.db"), null)
    assert.equal(from("notes.db"), null)
  })

  test("has the separator of every system on Windows, where the case does not matter", () => {
    const from = (file: string) => pathFromRepository(windows("D:\\"), "D:\\shop\\.postuisql", file)
    assert.equal(from("D:\\shop\\data\\é 漢.db"), "../data/é 漢.db")
    assert.equal(from("d:\\Shop\\data\\a.db"), "../data/a.db")
    assert.equal(from("D:\\a.db"), null)
    assert.equal(from("C:\\shop\\a.db"), null)
    assert.equal(from("\\\\server\\shop\\a.db"), null)
  })

  // As on the machines of GitHub: the repository has the short name that `%TEMP%` gives, and the file
  // its real one, or the other way round.
  test("is found behind a short name of Windows", () => {
    const short = "C:\\Users\\RUNNER~1"
    const real = "C:\\Users\\runneradmin"
    const existing = [real, `${real}\\shop`]
    const environment: PathEnvironment = {
      ...windows(short),
      realPath: (path) => {
        const long = path.replace(short, real)
        return existing.includes(long) ? long : path
      },
    }
    for (const [home, other] of [
      [short, real],
      [real, short],
    ] as const) {
      const from = (file: string) =>
        pathFromRepository(environment, `${home}\\shop\\.postuisql`, `${other}\\${file}`)
      assert.equal(from("shop\\é.db"), "../é.db")
      // The folder of the file does not exist yet.
      assert.equal(from("shop\\data\\new\\é.db"), "../data/new/é.db")
      assert.equal(from("blog\\é.db"), null)
    }
  })

  test("leads to the same file through a link", (t) => {
    const root = mkdtempSync(join(tmpdir(), "postuisql-"))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    mkdirSync(join(root, "real", "shop", ".postuisql"), { recursive: true })
    mkdirSync(join(root, "elsewhere"))
    symlinkSync(join(root, "real"), join(root, "link"), "junction")
    symlinkSync(join(root, "elsewhere"), join(root, "real", "shop", "data"), "junction")
    const from = (repository: string, ...file: string[]) =>
      pathFromRepository(
        systemEnvironment(),
        join(root, repository, "shop", ".postuisql"),
        join(root, ...file),
      )
    assert.equal(from("link", "real", "shop", "a.db"), "../a.db")
    assert.equal(from("real", "link", "shop", "a.db"), "../a.db")
    // A folder of the repository that is a link stays a folder of the repository.
    assert.equal(from("real", "real", "shop", "data", "a.db"), "../data/a.db")
    assert.equal(from("real", "elsewhere", "a.db"), null)
  })
})

test("the environment of the process is the real one", () => {
  const environment = systemEnvironment()
  assert.equal(environment.cwd, process.cwd())
  assert.equal(environment.home, homedir())
  assert.equal(environment.isDirectory(import.meta.dirname), true)
  assert.equal(environment.isDirectory(import.meta.filename), false)
  assert.equal(environment.realPath("/does/not/exist"), "/does/not/exist")
})
