// Uses the real keychain of this system, under a service name of its own, and cleans up.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { after, describe, test } from "node:test"
import type { ScopedRef } from "../core/index.ts"
import { runTool } from "./run-tool.ts"
import { createSecretStore } from "./secrets.ts"

const service = `PostuiSQL test ${randomUUID()}`
const store = createSecretStore({
  repository: '/work/it\'s "a" \\ b',
  service,
  pgpass: async () => null,
})
const key: ScopedRef = { scope: "user", name: "shop" }
const others: ScopedRef[] = [
  { scope: "repo", name: "shop" },
  { scope: "user", name: "-é \"q\" 'x' \\ $(y)" },
]

const status = await store.status()
const skip = process.platform === "linux" ? await headless() : false

/**
 * Why this Linux machine cannot save a password, or false when it can. macOS and Windows
 * always can. Without a desktop, a keyring may answer questions but be unable to save.
 */
async function headless(): Promise<string | false> {
  try {
    await store.set(key, "")
    await store.remove(key)
    return false
  } catch (error) {
    return String(error)
  }
}

function security(...args: string[]) {
  return runTool("/usr/bin/security", [...args, "-s", service, "-a", "user/shop"], "")
}

after(async () => {
  if (skip === false) {
    for (const each of [key, ...others]) {
      await store.remove(each)
    }
  }
})

describe("the real keychain", { skip }, () => {
  test("is available", () => {
    assert.deepEqual(status, { available: true })
  })

  test("keeps every password intact until it is deleted", async () => {
    const values = [
      "plain",
      "",
      " a b ",
      'p"q\\r',
      "0x41",
      "é✓🔑",
      "two\nlines\n",
      "x".repeat(1200),
    ]
    for (const each of [key, ...others]) {
      assert.equal(await store.get(each), null)
      for (const value of values) {
        await store.set(each, value)
        assert.equal(await store.get(each), value)
      }
    }
    for (const each of [key, ...others]) {
      await store.remove(each)
      assert.equal(await store.get(each), null)
      await store.remove(each)
    }
  })

  test("agrees with the security command", { skip: process.platform !== "darwin" }, async () => {
    await store.set(key, "from PostuiSQL")
    assert.equal((await security("find-generic-password", "-w")).stdout, "from PostuiSQL\n")

    const changed = await security("add-generic-password", "-U", "-w", "from security")
    assert.equal(changed.status, 0)
    assert.equal(await store.get(key), "from security")

    await store.remove(key)
    assert.equal((await security("find-generic-password")).status, 44)
  })
})
