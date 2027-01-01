import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { inspect } from "node:util"
import type { ConnectionTarget, Profile } from "../core/index.ts"
import { Secret } from "../core/index.ts"
import {
  type ConnectionOptions,
  ParamsError,
  parseConnectionString,
  resolveParams,
  type System,
} from "./params.ts"

type Plain = Omit<ConnectionOptions, "password"> & { password?: string }

/** Shows the password and drops the missing options, so that a table can compare them. */
function plain({ password, ...options }: ConnectionOptions): Plain {
  const all = { ...options, password: password?.reveal() }
  return Object.fromEntries(Object.entries(all).filter(([, value]) => value !== undefined))
}

function errorOf(text: string): string {
  try {
    parseConnectionString(text)
  } catch (error) {
    assert.ok(error instanceof ParamsError, String(error))
    return error.message
  }
  assert.fail(`${text} was accepted`)
}

const system: System = { platform: "linux", env: {}, homeDirectory: "/home/ada", userName: "ada" }

describe("connection strings", () => {
  const accepted: [text: string, options: Plain][] = [
    ["postgres://", {}],
    ["postgresql://localhost", { host: "localhost" }],
    ["POSTGRES://localhost", { host: "localhost" }],
    ["postgres://db:5433", { host: "db", port: 5433 }],
    ["postgres://db:/shop", { host: "db", database: "shop" }],
    ["postgres:///shop", { database: "shop" }],
    ["postgres://ada@db/shop", { user: "ada", host: "db", database: "shop" }],
    [
      "  postgres://ada:pw@db:1/shop\n",
      { user: "ada", password: "pw", host: "db", port: 1, database: "shop" },
    ],
    ["postgres://ada:@db", { user: "ada", host: "db" }],
    ["postgres://ada:a:b#c@db", { user: "ada", password: "a:b#c", host: "db" }],
    [
      "postgres://a%40b:p%2Fw%3A%25%C3%A9@db/my%20shop",
      { user: "a@b", password: "p/w:%é", host: "db", database: "my shop" },
    ],
    ["postgres://ada:a+b@db", { user: "ada", password: "a+b", host: "db" }],
    ["postgres://[::1]", { host: "::1" }],
    [
      "postgres://ada@[2001:db8::1]:65535/shop",
      { user: "ada", host: "2001:db8::1", port: 65535, database: "shop" },
    ],
    ["postgres://[fe80::1%25en0]/shop", { host: "fe80::1%en0", database: "shop" }],
    ["postgres://%2Fvar%2Frun/shop", { host: "/var/run", database: "shop" }],
    ["postgres:///shop?host=/tmp&port=5433", { host: "/tmp", port: 5433, database: "shop" }],
    ["postgres://db?dbname=shop&user=ada", { host: "db", database: "shop", user: "ada" }],
    ["postgres://db?password=a%26b=c&", { host: "db", password: "a&b=c" }],
    [
      "postgres://db?sslmode=verify-ca&sslrootcert=%2Fcerts%2Fca.pem",
      { host: "db", sslMode: "verify-ca", sslRootCert: "/certs/ca.pem" },
    ],
    ["postgres://db?ssl=true", { host: "db", sslMode: "require" }],
    [
      "postgres://db?application_name=job&connect_timeout=10&options=-c%20a%3Db",
      { host: "db", applicationName: "job", connectTimeout: 10, options: "-c a=b" },
    ],
    ["", {}],
    ["host=db", { host: "db" }],
    [
      " host = db  port=5433\tdbname=shop\nuser=ada ",
      { host: "db", port: 5433, database: "shop", user: "ada" },
    ],
    ["password='two words' host=db", { password: "two words", host: "db" }],
    ["password='it\\'s \\\\'", { password: "it's \\" }],
    ["password=two\\ words", { password: "two words" }],
    ["password=a=b", { password: "a=b" }],
    ["host='' port=5433", { port: 5433 }],
    ["host=a host=b", { host: "b" }],
    ["host=::1 connect_timeout=-1", { host: "::1", connectTimeout: 0 }],
  ]
  for (const [text, options] of accepted) {
    test(`reads ${JSON.stringify(text)}`, () => {
      const parsed = parseConnectionString(text)
      assert.deepEqual(plain(parsed.options), options)
      assert.deepEqual(parsed.warnings, [])
    })
  }

  for (const sslmode of ["disable", "prefer", "require", "verify-ca", "verify-full"]) {
    test(`reads sslmode ${sslmode} in both forms`, () => {
      assert.equal(
        parseConnectionString(`postgres://db?sslmode=${sslmode}`).options.sslMode,
        sslmode,
      )
      assert.equal(parseConnectionString(`sslmode=${sslmode}`).options.sslMode, sslmode)
    })
  }

  const refused: [text: string, message: RegExp][] = [
    ["mysql://db/shop", /must start with postgres:\/\/ or postgresql:\/\//],
    ["postgres://db:abc", /port in the connection URL must be a whole number from 1 to 65535/],
    ["postgres://db:0", /port in the connection URL must be/],
    ["postgres://db:65536", /port in the connection URL must be/],
    ["postgres://db:-1", /port in the connection URL must be/],
    ["postgres://::1/shop", /Put an IPv6 address in brackets/],
    ["postgres://[::1/shop", /no closing "\]"/],
    ["postgres://[]/shop", /brackets in the connection URL are empty/],
    ["postgres://[::1]5432", /may follow "\]"/],
    ["postgres://a:1,b:2/shop", /lists several hosts/],
    ["postgres://a%zz@db", /The user name in the connection URL has an invalid percent-encoding/],
    ["postgres://db/%ff", /The database name in the connection URL has an invalid percent-encod/],
    ["postgres://db/a%00b", /The database name contains a null character/],
    ["postgres://db?sslmode", /An option in the connection URL has no value/],
    ["postgres://db?sslmod=require", /option "sslmod" is not supported. Use one of host, port/],
    ["postgres://db?toString=1", /option "toString" is not supported/],
    ["postgres://db?sslmode=allow", /"sslmode" must be one of disable, .*verify-full, not "allow"/],
    [
      "postgres://db?channel_binding=yes",
      /"channel_binding" must be one of prefer, require, disable, not "yes"/,
    ],
    ["postgres://db?port=5432x", /"port" must be a whole number from 1 to 65535/],
    ["host=a,b", /"host" lists several hosts/],
    ["connect_timeout=soon", /"connect_timeout" must be a whole number of seconds/],
    ["shop-local", /"name=value" pair at character 1\./],
    ["host=db shop", /"name=value" pair at character 9\./],
    ["host=db =shop", /"name=value" pair at character 9\./],
    ["host=db user='ada", /quote opened at character 14 of the connection string is never closed/],
    ["service=shop", /option "service" is not supported/],
  ]
  for (const [text, message] of refused) {
    test(`refuses ${JSON.stringify(text)}`, () => {
      assert.match(errorOf(text), message)
    })
  }

  // In each of these, "hunter" or "secret" is part of a password.
  const leaks = [
    "postgres://ada:hunter/secret@db/shop",
    "postgres://ada:hunter?secret@db/shop",
    "postgres://ada:hunter@secret@db/shop",
    "postgres://ada:hunter:secret/x@db/shop",
    "postgres://ada:hunter%secret@db/shop",
    "postgres://ada:hunter%00secret@db",
    "postgres://ada:1234/secret@db/shop",
    "postgres://db?password=hunter&secret",
    "postgres://db?password=hunter&secret=1",
    "password=hunter secret",
    "password=hunter secret=1",
    "password='hunter secret",
  ]
  for (const text of leaks) {
    test(`does not repeat the password when refusing ${JSON.stringify(text)}`, () => {
      assert.doesNotMatch(errorOf(text), /hunter|secret/)
    })
  }

  for (const mode of ["prefer", "require", "disable"]) {
    test(`reads channel_binding ${mode} in both forms`, () => {
      for (const text of [
        `postgres://db?sslmode=require&channel_binding=${mode}`,
        `host=db sslmode=require channel_binding=${mode}`,
      ]) {
        const { options, warnings } = parseConnectionString(text)
        assert.deepEqual(plain(options), { host: "db", sslMode: "require", channelBinding: mode })
        assert.deepEqual(warnings, [])
      }
    })
  }

  test("ignores the options of Prisma with a warning, but not those about encryption", () => {
    const parsed = parseConnectionString("postgres://db/shop?schema=public&pgbouncer=true")
    assert.deepEqual(plain(parsed.options), { host: "db", database: "shop" })
    assert.deepEqual(parsed.warnings, [
      'The connection option "schema" is not supported and was ignored.',
      'The connection option "pgbouncer" is not supported and was ignored.',
    ])
    assert.match(errorOf("postgres://db/shop?sslaccept=strict"), /"sslaccept" is not supported/)
  })
})

describe("resolved parameters", () => {
  test("use the defaults when nothing is given", () => {
    const { host, port, user, database, sslMode, password } = resolveParams({}, system)
    assert.deepEqual(
      { host, port, user, database, sslMode, password },
      {
        host: "localhost",
        port: 5432,
        user: "ada",
        database: "ada",
        sslMode: "prefer",
        password: undefined,
      },
    )
  })

  test("name the database after the resolved user", () => {
    assert.equal(resolveParams({ explicit: { user: "bob" } }, system).database, "bob")
  })

  test("take each value from the first source that has it", () => {
    const env = {
      PGHOST: "env-host",
      PGPORT: "3",
      PGDATABASE: "env-db",
      PGUSER: "env-user",
      PGPASSWORD: "env-pw",
    }
    const params = resolveParams(
      {
        explicit: { host: "explicit-host", database: "", port: undefined },
        profile: { host: "profile-host", port: 2, database: "profile-db" },
      },
      { ...system, env },
    )
    assert.equal(params.host, "explicit-host")
    assert.equal(params.port, 2)
    assert.equal(params.database, "profile-db")
    assert.equal(params.user, "env-user")
    assert.equal(params.password?.reveal(), "env-pw")
  })

  test("prefer an explicit password, then the one of the profile", () => {
    const withEnv = { ...system, env: { PGPASSWORD: "env" } }
    const profile = { password: new Secret("profile") }
    const explicit = { password: new Secret("explicit") }
    assert.equal(resolveParams({ explicit, profile }, withEnv).password?.reveal(), "explicit")
    assert.equal(resolveParams({ profile }, withEnv).password?.reveal(), "profile")
  })

  test("read every supported variable", () => {
    const env = {
      PGHOST: "db",
      PGPORT: "5433",
      PGDATABASE: "shop",
      PGUSER: "bob",
      PGPASSWORD: "pw",
      PGSSLMODE: "verify-full",
      PGSSLROOTCERT: "C:\\certs\\ca.pem",
      PGAPPNAME: "job",
      PGCONNECT_TIMEOUT: "7",
      PGOPTIONS: "-c a=b",
    }
    assert.deepEqual(plain(resolveParams({}, { ...system, platform: "win32", env })), {
      host: "db",
      port: 5433,
      database: "shop",
      user: "bob",
      password: "pw",
      sslMode: "verify-full",
      sslRootCert: "C:\\certs\\ca.pem",
      readOnly: false,
      applicationName: "job",
      connectTimeout: 7,
      options: "-c a=b",
    })
  })

  test("ignore empty variables, and wrong ones that are not needed", () => {
    const env = { PGHOST: "", PGPORT: "wrong" }
    const params = resolveParams({ explicit: { port: 1 } }, { ...system, env })
    assert.equal(params.host, "localhost")
    assert.equal(params.port, 1)
  })

  test("name the variable that is wrong", () => {
    const wrong = (env: System["env"]) => () => resolveParams({}, { ...system, env })
    assert.throws(wrong({ PGPORT: "abc" }), /^ParamsError: PGPORT must be a whole number/)
    assert.throws(wrong({ PGSSLMODE: "on" }), /^ParamsError: PGSSLMODE must be one of/)
  })

  test("need a user name when the system has none", () => {
    const nameless = { ...system, userName: undefined }
    assert.throws(() => resolveParams({}, nameless), /set PGUSER/)
    assert.equal(resolveParams({}, { ...nameless, env: { PGUSER: "bob" } }).user, "bob")
  })

  test("verify the server when the authorities of the system are asked for", () => {
    const explicit = { sslRootCert: "system" }
    const { sslMode, sslRootCert } = resolveParams({ explicit }, system)
    assert.deepEqual({ sslMode, sslRootCert }, { sslMode: "verify-full", sslRootCert: "system" })
    assert.throws(
      () => resolveParams({ explicit: { ...explicit, sslMode: "require" } }, system),
      /sslrootcert=system needs sslmode=verify-full, not require/,
    )
  })

  const saved: Profile = {
    scope: "repo",
    name: "shop",
    host: "db",
    port: 5433,
    database: "shop",
    user: "bob",
    sslMode: "require",
    sslRootCert: null,
    readOnly: true,
  }

  test("take a saved profile and are a connection target, both without an adapter", () => {
    const target: ConnectionTarget = resolveParams({ profile: saved }, system)
    const { host, port, database, user, sslMode, sslRootCert, readOnly } = target
    assert.deepEqual(
      { scope: "repo", name: "shop", host, port, database, user, sslMode, sslRootCert, readOnly },
      saved,
    )
  })

  test("stay read-only when any source asks for it", () => {
    const readOnly = (explicit: ConnectionOptions, profile: ConnectionOptions) =>
      resolveParams({ explicit, profile }, system).readOnly
    assert.equal(readOnly({}, {}), false)
    assert.equal(readOnly({ readOnly: true }, { ...saved, readOnly: false }), true)
    assert.equal(readOnly({ readOnly: false }, saved), true)
  })

  test("read PGCHANNELBINDING when neither the URL nor the profile chooses", () => {
    const withEnv = { ...system, env: { PGCHANNELBINDING: "require" } }
    assert.equal(resolveParams({}, system).channelBinding, undefined)
    assert.equal(resolveParams({ profile: saved }, withEnv).channelBinding, "require")
    const profile: Profile = { ...saved, channelBinding: "prefer" }
    assert.equal(resolveParams({ profile }, withEnv).channelBinding, "prefer")
    const explicit: ConnectionOptions = { channelBinding: "disable" }
    assert.equal(resolveParams({ explicit, profile }, withEnv).channelBinding, "disable")
    assert.throws(
      () => resolveParams({}, { ...system, env: { PGCHANNELBINDING: "on" } }),
      /^ParamsError: PGCHANNELBINDING must be one of prefer, require, disable, not "on"\./,
    )
  })

  test("read PGSSLROOTCERT when the profile names no file", () => {
    const env = { PGSSLROOTCERT: "/certs/ca.pem" }
    const params = resolveParams({ profile: saved }, { ...system, env })
    assert.equal(params.sslRootCert, "/certs/ca.pem")
  })

  test("never replace the authorities of the system that a profile or a URL asks for", () => {
    const withEnv = { ...system, env: { PGSSLROOTCERT: "/certs/ca.pem" } }
    const profile: Profile = { ...saved, sslMode: "verify-full", sslRootCert: "system" }
    const { options } = parseConnectionString("postgres://db/shop?sslrootcert=system")
    const params = resolveParams({ profile }, withEnv)
    for (const { sslMode, sslRootCert } of [
      params,
      resolveParams({ explicit: options }, withEnv),
      // To connect again, for example to another database.
      resolveParams({ profile: params }, withEnv),
    ]) {
      assert.deepEqual({ sslMode, sslRootCert }, { sslMode: "verify-full", sslRootCert: "system" })
    }
  })

  test("work with the machine the test runs on", () => {
    assert.equal(resolveParams({ explicit: { user: "ada", host: "db" } }).host, "db")
  })

  test("never show the password", () => {
    const { options } = parseConnectionString("postgres://ada:hunter2@db/shop")
    const params = resolveParams({ explicit: options }, system)
    assert.equal(params.password?.reveal(), "hunter2")
    for (const value of [options, params, { ...params }, params.password]) {
      const shown = [
        String(value),
        `${value}`,
        JSON.stringify(value),
        inspect(value, { showHidden: true, depth: null }),
        inspect(value, { customInspect: false }),
      ]
      assert.doesNotMatch(shown.join("\n"), /hunter2/)
    }
  })
})
