import assert from "node:assert/strict"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { afterEach, beforeEach, describe, test } from "node:test"
import { isCancelled } from "../core/index.ts"
import { createWholeFile } from "./backup-file.ts"

const isWindows = process.platform === "win32"

describe("a whole file", () => {
  let root = ""
  let path = ""
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "postuisql-")))
    path = join(root, "sauvegardes é", "shop.dump")
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  /** What is in the folder of the file, which may not be there. */
  const left = () => (existsSync(dirname(path)) ? readdirSync(dirname(path)) : [])

  test("has its name only once it is made, and is for its owner only", async () => {
    const sizes: number[] = []
    await createWholeFile(
      path,
      async (file) => {
        const [hidden = "", ...others] = left()
        assert.match(hidden, /^\.shop\.dump\.[0-9a-f]{12}\.tmp$/)
        assert.deepEqual(others, [])
        assert.equal(basename(dirname(file)), hidden)
        assert.deepEqual(readdirSync(dirname(file)), [])
        if (!isWindows) {
          assert.equal(statSync(dirname(file)).mode & 0o777, 0o700)
        }
        writeFileSync(file, "the rows", { mode: 0o644 })
      },
      { onProgress: (bytes) => sizes.push(bytes) },
    )
    assert.deepEqual(left(), ["shop.dump"])
    assert.equal(readFileSync(path, "utf8"), "the rows")
    assert.equal(sizes.at(-1), 8)
    if (!isWindows) {
      assert.equal(statSync(path).mode & 0o777, 0o600)
      assert.equal(statSync(dirname(path)).mode & 0o777, 0o700)
    }
  })

  test("tells its size while it is made", async () => {
    await new Promise<void>((resolve, reject) => {
      let written = () => {}
      const seen = new Promise<void>((done) => {
        written = done
      })
      createWholeFile(
        path,
        async (file) => {
          writeFileSync(file, "half")
          await seen
        },
        {
          onProgress: (bytes) => {
            if (bytes === 4) {
              written()
            }
          },
        },
      ).then(resolve, reject)
    })
  })

  test("leaves nothing when it cannot be made, is cancelled or was not written", async () => {
    const failed = async (file: string) => {
      writeFileSync(file, "a part")
      throw new Error("the disk is full.")
    }
    await assert.rejects(createWholeFile(path, failed), { message: "the disk is full." })
    assert.deepEqual(left(), [])

    const controller = new AbortController()
    const cancelled = async (file: string) => {
      writeFileSync(file, "all of it")
      controller.abort()
    }
    await assert.rejects(
      createWholeFile(path, cancelled, { signal: controller.signal }),
      isCancelled,
    )
    assert.deepEqual(left(), [])

    await assert.rejects(
      createWholeFile(path, async () => {}),
      /was not written/,
    )
    assert.deepEqual(left(), [])
  })

  test("never replaces what is there, before or since", async () => {
    mkdirSync(dirname(path))
    writeFileSync(path, "older")
    let asked = false
    const taken = { message: `${path} is already there, and a backup never replaces a file.` }
    const ask = async () => {
      asked = true
    }
    await assert.rejects(createWholeFile(path, ask), taken)
    assert.equal(asked, false)
    rmSync(path)

    const late = async (file: string) => {
      writeFileSync(file, "ours")
      writeFileSync(path, "of somebody else")
    }
    await assert.rejects(createWholeFile(path, late), taken)
    assert.equal(readFileSync(path, "utf8"), "of somebody else")
    assert.deepEqual(left(), ["shop.dump"])
  })

  test("does not follow a link that leads nowhere", { skip: isWindows }, async () => {
    mkdirSync(dirname(path))
    symlinkSync(join(root, "elsewhere"), path)
    await assert.rejects(
      createWholeFile(path, async (file) => writeFileSync(file, "x")),
      /already there/,
    )
    assert.equal(existsSync(join(root, "elsewhere")), false)
  })

  test("names the path when its folder cannot be used", async () => {
    writeFileSync(dirname(path), "a file in place of the folder")
    await assert.rejects(
      createWholeFile(path, async () => {}),
      (error: Error) => error.message.startsWith(`Could not save ${path}: `),
    )
    assert.deepEqual(readdirSync(root), [basename(dirname(path))])
  })

  test("says where the part is that could not be removed", {
    // Neither the administrator nor Windows is stopped by these permissions.
    skip: isWindows || process.getuid?.() === 0,
  }, async () => {
    let hidden = ""
    const stuck = async (file: string) => {
      hidden = dirname(file)
      writeFileSync(file, "a part")
      chmodSync(hidden, 0o500)
      throw new Error("the tool failed.")
    }
    await assert.rejects(createWholeFile(path, stuck), {
      message: `the tool failed.\nA part of the backup is still in ${hidden}. Delete this folder.`,
    })
    chmodSync(hidden, 0o700)
  })
})
