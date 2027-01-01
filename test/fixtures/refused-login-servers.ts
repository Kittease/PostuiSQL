// Tests whose servers cannot be used: the keeper refuses them, or they cannot be prepared.
// `test/login-servers.test.ts` runs them, with Node and compiled: they must fail and end, not wait.
import { describe, test } from "node:test"
import { onEach, useLoginServers } from "../helpers/login-servers.ts"

describe("a file without servers", () => {
  const servers = useLoginServers(() => {
    throw new Error("The servers cannot be prepared.")
  })

  test("needs servers", () => onEach(servers, async () => {}))
})
