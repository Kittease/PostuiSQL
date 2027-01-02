// What `pg_dump` receives for each profile, and the backups that are refused before it is looked for.
// `backup.int.test.ts` makes real ones.
import assert from "node:assert/strict"
import { resolve } from "node:path"
import { describe, test } from "node:test"
import { createFakeServices } from "../../core/fakes/index.ts"
import type { BackupRequest, ConnectionTarget } from "../../core/index.ts"
import { connectionVariables, createBackupService } from "./backup.ts"

const target: ConnectionTarget = {
  host: "db.example.com",
  port: 5433,
  database: "host=x",
  user: "ada",
  sslMode: "prefer",
  sslRootCert: null,
  readOnly: false,
}
const file = "certificates/ca.crt"

test("a program receives the whole target, and no file of the home directory", () => {
  assert.deepEqual(connectionVariables(target), {
    PGHOST: "db.example.com",
    PGPORT: "5433",
    PGUSER: "ada",
    PGDATABASE: "host=x",
    PGSSLMODE: "prefer",
    PGSSLROOTCERT: "none",
    PGSSLCERT: "none",
    PGPASSFILE: "none",
    PGGSSENCMODE: "disable",
    PGCONNECT_TIMEOUT: "60",
  })
})

describe("the encryption of", () => {
  for (const [sslMode, sslRootCert, authorities] of [
    ["disable", null, "none"],
    ["prefer", null, "none"],
    // As for us, `prefer` accepts any certificate, also with a file.
    ["prefer", file, "none"],
    ["require", null, "none"],
    ["require", file, resolve(file)],
    ["verify-ca", file, resolve(file)],
    ["verify-full", null, "system"],
    ["verify-full", "system", "system"],
    ["verify-full", file, resolve(file)],
  ] as const) {
    test(`sslmode=${sslMode} with ${sslRootCert ?? "no file"} is the same for the program`, () => {
      const { PGSSLMODE, PGSSLROOTCERT } = connectionVariables({ ...target, sslMode, sslRootCert })
      assert.deepEqual([PGSSLMODE, PGSSLROOTCERT], [sslMode, authorities])
    })
  }

  test("a Unix socket is none, whatever the mode", () => {
    const local: ConnectionTarget = { ...target, host: "/tmp", sslMode: "verify-ca" }
    const { PGHOST, PGSSLMODE } = connectionVariables(local)
    assert.deepEqual([PGHOST, PGSSLMODE], ["/tmp", "disable"])
  })

  test("a login that is bound to the certificate, or not, stays so", () => {
    for (const channelBinding of ["require", "disable"] as const) {
      const variables = connectionVariables({ ...target, channelBinding })
      assert.equal(variables.PGCHANNELBINDING, channelBinding)
    }
  })
})

describe("before any program is looked for", () => {
  const request: BackupRequest = { kind: "complete", schemas: [], tool: "no-such-pg_dump" }
  const prepare = async (changes: Partial<ConnectionTarget>, asked: Partial<BackupRequest> = {}) =>
    createBackupService().prepare(
      await createFakeServices().connections.connect(
        { ...target, database: "shop", ...changes },
        null,
      ),
      { ...request, ...asked },
    )

  test("verify-ca without a file is refused", async () => {
    for (const sslRootCert of [null, "system"]) {
      await assert.rejects(prepare({ sslMode: "verify-ca", sslRootCert }), {
        name: "RefusedError",
        message:
          "With sslmode=verify-ca, pg_dump cannot use the certificate authorities of this computer. Give the certificate file of the authority as sslrootcert, or choose sslmode=verify-full.",
      })
    }
  })

  test("the kind that no program makes is refused", async () => {
    await assert.rejects(prepare({}, { kind: "tables" }), {
      name: "RefusedError",
      message: "PostuiSQL can only make a complete backup of a PostgreSQL database.",
    })
  })

  test("a program that is missing is an error, which says what to install", async () => {
    await assert.rejects(prepare({}), {
      name: "Error",
      message:
        "no-such-pg_dump was not found. Install the client programs of PostgreSQL 18 or later.",
    })
  })
})
