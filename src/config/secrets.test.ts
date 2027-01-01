import assert from "node:assert/strict"
import { describe, test } from "node:test"
import {
  type FakeTool,
  fakePowerShell,
  fakeSecretTool,
  fakeSecurity,
} from "../../test/helpers/fake-keychains.ts"
import type { ConnectionTarget, ScopedRef, SecretService } from "../core/index.ts"
import { ToolError, type ToolFailure, type ToolRunner } from "./run-tool.ts"
import { createSecretStore, SecretStoreError } from "./testing.ts"

const secret = "s3cret-value"
const user: ScopedRef = { scope: "user", name: "shop" }
const repo: ScopedRef = { scope: "repo", name: "shop" }

const pgpass = async () => null
const target: ConnectionTarget = {
  host: "localhost",
  port: 5432,
  database: "shop",
  user: "ada",
  sslMode: "prefer",
  sslRootCert: null,
  readOnly: false,
}

const systems: { platform: string; tool: () => FakeTool; command: string }[] = [
  { platform: "darwin", tool: fakeSecurity, command: "/usr/bin/security" },
  { platform: "linux", tool: fakeSecretTool, command: "secret-tool" },
  {
    platform: "win32",
    tool: fakePowerShell,
    command: "D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
  },
]

// The return type proves that the store can be used as `Services.secrets`.
function open(
  platform: string,
  run: ToolRunner,
  repository: string | null = "/work/a",
): SecretService {
  return createSecretStore({ repository, platform, run, env: { SystemRoot: "D:\\Win" }, pgpass })
}

/** A tool that always ends the same way. */
function ending(status: number | null, stdout: string, stderr: string): ToolRunner {
  return async () => ({ status, stdout, stderr })
}

function failing(failure: ToolFailure): ToolRunner {
  return async (command) => {
    throw new ToolError(failure, command)
  }
}

/** Runs the operation, checks that it fails as expected, and returns the message. */
async function failure(operation: Promise<unknown>, kind: "unavailable" | "invalid") {
  try {
    await operation
  } catch (error) {
    assert.ok(error instanceof SecretStoreError)
    assert.equal(error.failure, kind)
    return error.message
  }
  return assert.fail("the operation should have failed")
}

for (const { platform, tool, command } of systems) {
  describe(platform, () => {
    test("sets, gets, replaces and deletes a password", async () => {
      const fake = tool()
      const store = open(platform, fake.run)
      assert.equal(await store.get(user), null)
      await store.set(user, "first")
      await store.set(user, secret)
      assert.equal(await store.get(user), secret)
      assert.deepEqual([...fake.entries], [["PostuiSQL|user/shop", secret]])
      await store.remove(user)
      assert.equal(await store.get(user), null)
      await store.remove(user)
      assert.ok(fake.calls.every((call) => call.command === command))
    })

    test("keeps unusual passwords and names intact", async () => {
      const store = open(platform, tool().run)
      const values = [
        "",
        " a b ",
        'p"q\\r',
        "0x41",
        '"',
        "é✓🔑",
        "two\nlines\n",
        "$(x) `y` 'z' %P%",
      ]
      for (const value of values) {
        const key: ScopedRef = { scope: "user", name: `--n "${value.trim().length}" \\ 'é'` }
        await store.set(key, value)
        assert.equal(await store.get(key), value)
      }
    })

    test("never puts the password in process arguments", async () => {
      const fake = tool()
      const store = open(platform, fake.run)
      await store.set(user, secret)
      await store.get(user)
      await store.remove(user)
      const forms = [
        secret,
        Buffer.from(secret).toString("hex"),
        Buffer.from(secret).toString("base64"),
      ]
      for (const { args } of fake.calls) {
        for (const form of forms) {
          assert.ok(!args.join(" ").toLowerCase().includes(form.toLowerCase()))
        }
      }
    })

    test("separates scopes and repositories", async () => {
      const { run } = tool()
      await open(platform, run).set(user, "of the user")
      await open(platform, run).set(repo, "of repository a")
      assert.equal(await open(platform, run).get(user), "of the user")
      assert.equal(await open(platform, run).get(repo), "of repository a")
      assert.equal(await open(platform, run, "/work/b").get(repo), null)
    })

    test("is available when the tool answers", async () => {
      assert.deepEqual(await open(platform, tool().run).status(), { available: true })
    })

    test("is unavailable when the tool is missing, silent or failing", async () => {
      const runners = [
        failing("not-found"),
        failing("timeout"),
        ending(2, secret, `password: "${secret}"`),
        ending(null, "", ""),
      ]
      for (const run of runners) {
        const store = open(platform, run)
        const status = await store.status()
        assert.ok(!status.available)
        assert.match(status.reason, /PGPASSWORD or a pgpass file/)
        for (const operation of [store.get(user), store.set(user, secret), store.remove(user)]) {
          assert.ok(!(await failure(operation, "unavailable")).includes(secret))
        }
      }
    })

    test("says where the engine of the profile looks for a password instead", async () => {
      const store = open(platform, failing("not-found"))
      const status = await store.status("mysql")
      assert.ok(!status.available)
      const reasons = [
        status.reason,
        await failure(store.get(user, "mysql"), "unavailable"),
        await failure(store.set(user, secret, "mysql"), "unavailable"),
        await failure(store.remove(user, "mysql"), "unavailable"),
      ]
      for (const reason of reasons) {
        assert.match(reason, /You can use MYSQL_PWD instead\.$/)
        assert.doesNotMatch(reason, /PGPASSWORD|pgpass/)
      }
    })

    test("refuses names it cannot store, before running anything", async () => {
      const fake = tool()
      await failure(
        open(platform, fake.run).set({ scope: "user", name: "a\nb" }, secret),
        "invalid",
      )
      await failure(open(platform, fake.run, null).get(repo), "invalid")
      assert.deepEqual(fake.calls, [])
    })
  })
}

test("macOS says when the keychain is locked or refused", async () => {
  const locked = await open("darwin", ending(36, "", "security: ...")).status()
  assert.ok(!locked.available)
  assert.match(locked.reason, /locked.*security unlock-keychain/)
  assert.match(
    await failure(open("darwin", ending(128, "", "")).get(user), "unavailable"),
    /cancelled/,
  )
})

test("macOS does not take a printed error for a saved password", async () => {
  await failure(open("darwin", ending(0, "", "security: error")).set(user, secret), "unavailable")
})

test("passwords the system would cut or refuse are not sent to it", async () => {
  for (const { platform, tool, longest } of [
    { platform: "darwin", tool: fakeSecurity, longest: 1900 },
    { platform: "win32", tool: fakePowerShell, longest: 1280 },
  ]) {
    const fake = tool()
    const store = open(platform, fake.run)
    await store.set(user, "x".repeat(longest))
    const calls = fake.calls.length
    const message = await failure(store.set(user, "x".repeat(2100)), "invalid")
    assert.match(message, /too long/)
    assert.ok(!message.includes("xxx"))
    assert.equal(fake.calls.length, calls)
  }
})

test("Linux tells a missing entry from a missing keyring service", async () => {
  // What secret-tool 0.20 prints on a headless machine; both cases end with 1.
  const headless = ending(
    1,
    "",
    "secret-tool: The name org.freedesktop.secrets was not provided by any .service files\n",
  )
  assert.equal(await open("linux", ending(1, "", "")).get(user), null)
  assert.match(await failure(open("linux", headless).get(user), "unavailable"), /GNOME Keyring/)
  const status = await open("linux", failing("not-found")).status()
  assert.ok(!status.available)
  assert.match(status.reason, /libsecret/)
})

test("Linux reports a password that was not saved", async () => {
  await failure(open("linux", ending(1, "", "")).set(user, secret), "unavailable")
})

test("other systems have no keychain", async () => {
  const store = open("freebsd", failing("not-found"))
  assert.equal((await store.status()).available, false)
  await failure(store.get(user), "unavailable")
})

describe("find", () => {
  /** A store whose keychain, environment and pgpass file hold what is given. */
  async function holding(
    run: ToolRunner,
    { saved, PGPASSWORD, file }: { saved?: string; PGPASSWORD?: string; file?: string },
  ) {
    const asked: ConnectionTarget[] = []
    const store = createSecretStore({
      repository: null,
      platform: "linux",
      run,
      env: { PGPASSWORD },
      pgpass: async (wanted) => {
        asked.push(wanted)
        return file ?? null
      },
    })
    if (saved !== undefined) {
      await store.set(user, saved)
    }
    return { store, asked }
  }
  const all = { saved: "saved", PGPASSWORD: "environment", file: "file" }

  test("takes the keychain first and looks no further", async () => {
    const { store, asked } = await holding(fakeSecretTool().run, all)
    assert.deepEqual(await store.find(target, user), { password: "saved", source: "keychain" })
    assert.deepEqual(asked, [])
  })

  test("then PGPASSWORD", async () => {
    const { store, asked } = await holding(fakeSecretTool().run, { ...all, saved: undefined })
    const found = await store.find(target, user)
    assert.deepEqual(found, { password: "environment", source: "environment" })
    assert.deepEqual(asked, [])
  })

  test("then pgpass, an empty PGPASSWORD counting as unset", async () => {
    const { store, asked } = await holding(fakeSecretTool().run, { PGPASSWORD: "", file: "file" })
    assert.deepEqual(await store.find(target, user), { password: "file", source: "pgpass" })
    assert.deepEqual(asked, [target])
  })

  test("then leaves it to a prompt", async () => {
    const { store } = await holding(fakeSecretTool().run, {})
    assert.equal(await store.find(target, user), null)
  })

  test("skips the keychain for a connection that is not saved", async () => {
    const fake = fakeSecretTool()
    const { store } = await holding(fake.run, { PGPASSWORD: "environment" })
    assert.equal((await store.find(target, null))?.source, "environment")
    assert.deepEqual(fake.calls, [])
  })

  test("goes on when the keychain is unavailable", async () => {
    const { store } = await holding(failing("not-found"), { file: "file" })
    assert.equal((await store.find(target, user))?.source, "pgpass")
  })
})
