import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type TestContext, test } from "node:test"
import { findByName, type Profile } from "../core/index.ts"
import { createConfigService } from "./testing.ts"

function directories(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "postuisql-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const user = join(root, "home")
  const repo = join(root, "work")
  mkdirSync(user)
  mkdirSync(repo)
  return { user, repo }
}

const shop: Profile = {
  scope: "repo",
  name: "shop",
  host: "localhost",
  port: 5432,
  database: "shop",
  user: "ada",
  sslMode: "prefer",
  sslRootCert: null,
  readOnly: false,
}

test("the service reads and writes the files of both scopes", async (t) => {
  const { user, repo } = directories(t)
  writeFileSync(join(user, "config.toml"), "[grid]\nwindow_size = 50\n")
  const config = createConfigService({ user, repo })
  assert.deepEqual(config.directories, { user, repo, state: join(user, "state") })

  await config.profiles.create(shop)
  await assert.rejects(config.profiles.create(shop), /already has a profile named shop/)
  await config.profiles.save(shop)
  assert.deepEqual((await config.profiles.list()).value, [shop])
  await config.profiles.rename(shop, "store")
  assert.equal(findByName((await config.profiles.list()).value, "store")?.host, "localhost")
  await config.profiles.remove({ scope: "repo", name: "store" })
  assert.deepEqual(await config.profiles.list(), { value: [], problems: [] })

  assert.equal((await config.settings()).value.grid.windowSize, 50)
  assert.deepEqual((await config.snippets.list()).value, [])
  assert.deepEqual((await config.reports.list()).value, [])
})

test("in the home directory there is only the user scope", async (t) => {
  const { user } = directories(t)
  const config = createConfigService({ user, repo: undefined })
  assert.equal(config.directories.repo, null)
  await assert.rejects(config.profiles.save(shop), /no repository in the home/)
})

test("problems in the files are passed on", async (t) => {
  const { user, repo } = directories(t)
  writeFileSync(join(repo, "profiles.toml"), "[profiles.shop]\npassword = 'hunter2'\n")
  const { value, problems } = await createConfigService({ user, repo }).profiles.list()
  assert.deepEqual(value, [])
  assert.ok(problems.some((problem) => problem.key === "profiles.shop.password"))
  assert.doesNotMatch(JSON.stringify(problems), /hunter2/)
})
