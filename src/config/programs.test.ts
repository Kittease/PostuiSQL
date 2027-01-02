import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { findProgram, findPrograms, type ProgramPlaces, systemProgram } from "./programs.ts"

/** A Windows with these files, whatever the case of their names. */
function windows(path: string | undefined, ...files: string[]): ProgramPlaces {
  const names = files.map((file) => file.toLowerCase())
  return {
    platform: "win32",
    path,
    systemRoot: "D:\\Windows",
    isFile: (file) => names.includes(file.toLowerCase()),
  }
}

const missing = "D:\\Windows\\System32\\ssh.exe"

describe("a program of Windows", () => {
  test("is the first one of PATH", () => {
    const places = windows("C:\\a;C:\\b;C:\\c", "C:\\b\\ssh.exe", "C:\\c\\ssh.exe")
    assert.equal(findProgram("ssh", places), "C:\\b\\ssh.exe")
  })

  test("is never looked for where the current folder decides", () => {
    for (const entry of ["", ".", "..", "bin", ".\\bin", "\\bin", "C:", "C:bin", "%HOME%\\bin"]) {
      const asked: string[] = []
      const found = findProgram("ssh", {
        platform: "win32",
        path: `${entry};C:\\b`,
        systemRoot: "D:\\Windows",
        isFile: (file) => {
          asked.push(file)
          return file === "C:\\b\\ssh.exe"
        },
      })
      assert.equal(found, "C:\\b\\ssh.exe", entry)
      assert.deepEqual(asked, ["C:\\b\\ssh.com", "C:\\b\\ssh.exe"], entry)
    }
  })

  test("is found in a folder with quotes, a separator at its end, or on a server", () => {
    const path = '"C:\\Program Files\\a";C:/b/;\\\\server\\tools'
    assert.equal(
      findProgram("ssh", windows(path, "C:\\Program Files\\a\\ssh.exe")),
      "C:\\Program Files\\a\\ssh.exe",
    )
    assert.equal(findProgram("ssh", windows(path, "C:/b\\ssh.exe")), "C:/b\\ssh.exe")
    assert.equal(
      findProgram("ssh", windows(path, "\\\\server\\tools\\ssh.exe")),
      "\\\\server\\tools\\ssh.exe",
    )
  })

  test("can have its extension", () => {
    assert.equal(findProgram("ssh.exe", windows("C:\\a", "C:\\a\\ssh.exe")), "C:\\a\\ssh.exe")
    assert.equal(findProgram("ssh.exe", windows("C:\\a")), missing)
  })

  test("is not a script, which only a shell can run", () => {
    assert.equal(findProgram("ssh", windows("C:\\a", "C:\\a\\ssh.cmd", "C:\\a\\ssh")), missing)
  })

  test("that is missing has a path, so that its name is not looked for again", () => {
    assert.equal(findProgram("ssh", windows("C:\\a")), missing)
    assert.equal(findProgram("ssh", windows(undefined)), missing)
  })

  test("that is given by its path stays as it is", () => {
    for (const path of ["C:\\a\\ssh.exe", "C:/a/ssh.exe", ".\\ssh.exe", "bin/ssh"]) {
      assert.equal(findProgram(path, windows("C:\\a", "C:\\a\\ssh.exe")), path)
    }
  })
})

describe("every program of a name", () => {
  const posix = (path: string | undefined, ...files: string[]): ProgramPlaces => ({
    platform: "linux",
    path,
    systemRoot: undefined,
    isFile: (file) => files.includes(file),
  })

  test("comes from PATH, then from the other folders, once each", () => {
    const places = posix("/a:/b/:/c:/a", "/a/pg_dump", "/b/pg_dump", "/usr/lib/pg/pg_dump")
    assert.deepEqual(findPrograms("pg_dump", ["/usr/lib/pg", "/b", "/none"], places), [
      "/a/pg_dump",
      "/b/pg_dump",
      "/usr/lib/pg/pg_dump",
    ])
    assert.deepEqual(findPrograms("pg_dump", [], posix(undefined, "/a/pg_dump")), [])
  })

  test("is never one that the current folder decides", () => {
    const everywhere: ProgramPlaces = {
      platform: "linux",
      path: ":.:bin:../bin:/a",
      systemRoot: undefined,
      isFile: () => true,
    }
    assert.deepEqual(findPrograms("pg_dump", ["tools", "C:\\tools"], everywhere), ["/a/pg_dump"])
    const onWindows: ProgramPlaces = {
      platform: "win32",
      path: ";.;bin;\\bin;C:\\a",
      systemRoot: "C:\\Windows",
      isFile: (file) => file.endsWith(".exe"),
    }
    assert.deepEqual(findPrograms("pg_dump", ["/usr/bin", "tools", "D:\\b"], onWindows), [
      "C:\\a\\pg_dump.exe",
      "D:\\b\\pg_dump.exe",
    ])
  })
})

test("the other systems look for a name themselves", () => {
  for (const platform of ["darwin", "linux"] as const) {
    const places = { platform, path: "/a", systemRoot: undefined, isFile: () => true }
    assert.equal(findProgram("secret-tool", places), "secret-tool")
  }
})

test("a program that comes with Windows is in its own folder", () => {
  assert.equal(systemProgram("cmd.exe", "D:\\Windows"), "D:\\Windows\\System32\\cmd.exe")
  for (const root of [undefined, "", "Windows", "\\Windows"]) {
    assert.equal(systemProgram("cmd.exe", root), "C:\\Windows\\System32\\cmd.exe")
  }
})
