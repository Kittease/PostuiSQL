// What `docker-compose.yml` starts, as Compose reads it. Nothing is started or stopped here.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { developmentServers } from "../scripts/servers.ts"

const root = fileURLToPath(new URL("..", import.meta.url))

/** The names of the services that Compose sees with some options. */
function servicesWith(...options: string[]): string[] {
  const args = ["compose", ...options, "config", "--services"]
  const { status, stdout, stderr } = spawnSync("docker", args, { cwd: root, encoding: "utf8" })
  assert.equal(status, 0, stderr)
  return stdout.trim().split("\n").sort()
}

test("only the server of PostgreSQL starts without being asked for", () => {
  assert.deepEqual(servicesWith(), ["postgres"])
})

test("each other server is behind the profile of its engine, and none is unknown", () => {
  const services = developmentServers.flatMap(({ service }) => service ?? [])
  // The SSH server is for tests only.
  assert.deepEqual(servicesWith("--profile", "ssh"), ["postgres", "ssh"])
  assert.deepEqual(servicesWith("--profile", "*"), [...services, "ssh"].sort())
  for (const { engine, service } of developmentServers) {
    if (service !== null) {
      const expected = [...new Set(["postgres", service])].sort()
      assert.deepEqual(servicesWith("--profile", engine), expected)
    }
  }
})
