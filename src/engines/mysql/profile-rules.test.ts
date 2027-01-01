// What a URL says to connect to MySQL or MariaDB and to make a profile of it, and where the password
// is looked for.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import type { System } from "../../core/index.ts"
import { mariadbEngine } from "../mariadb/mariadb.engine.ts"
import { passwordIn } from "./create-driver.ts"
import { mysqlEngine } from "./mysql.engine.ts"

const system: System = {
  platform: "linux",
  // Those of PostgreSQL, and one that no program of MySQL reads either.
  env: { PGUSER: "eve", PGHOST: "pg", PGPASSWORD: "hunter2", MYSQL_HOST: "other" },
  homeDirectory: "/home/ada",
  userName: "ada",
}

for (const { id, name, profile } of [mysqlEngine, mariadbEngine]) {
  describe(name, () => {
    const connect = (rest: string) => profile.readUrl(`${id}://${rest}`, system)
    const fill = (rest: string) => profile.readUrlFields(`${id}://${rest}`, "ada")

    test("a URL gives every part of a server, and its password apart", () => {
      const { target, password, options, warnings } = connect(
        "b%40b:p%40ss@db.internal:3307/my%20shop?sslmode=verify-ca&sslrootcert=/ca.pem&connect_timeout=5&charset=utf8mb4",
      )
      assert.deepEqual(target, {
        host: "db.internal",
        port: 3307,
        database: "my shop",
        user: "b@b",
        sslMode: "verify-ca",
        sslRootCert: "/ca.pem",
        readOnly: false,
        engine: id,
      })
      assert.equal(password?.reveal(), "p@ss")
      assert.equal(options.timeoutMs, 5000)
      assert.deepEqual(warnings, [
        'The connection option "charset" is not supported and was ignored.',
      ])
    })

    test("what a URL leaves out is never taken from the variables of PostgreSQL", () => {
      const { target, password } = connect("/shop")
      assert.deepEqual(target, {
        host: "localhost",
        port: 3306,
        database: "shop",
        user: "ada",
        sslMode: "prefer",
        sslRootCert: null,
        readOnly: false,
        engine: id,
      })
      assert.equal(password, null)
    })

    test("the modes of its own programs are understood, whatever their case", () => {
      for (const [option, mode] of [
        ["sslmode=require", "require"],
        ["ssl-mode=DISABLED", "disable"],
        ["ssl-mode=preferred", "prefer"],
        ["ssl_mode=REQUIRED", "require"],
        ["ssl-mode=VERIFY_CA", "verify-ca"],
        ["ssl-mode=VERIFY_IDENTITY&ssl-ca=/ca.pem", "verify-full"],
        ["sslaccept=strict", "verify-full"],
        ["sslrootcert=system", "verify-full"],
      ] as const) {
        assert.equal(connect(`db/shop?${option}`).target.sslMode, mode, option)
      }
    })

    test("a socket is a host, in the place of one or as an option", () => {
      assert.equal(connect("ada@%2Ftmp%2Fmysql.sock/shop").target.host, "/tmp/mysql.sock")
      assert.equal(
        connect("ada@localhost/shop?socket=/tmp/mysql.sock").target.host,
        "/tmp/mysql.sock",
      )
    })

    test("only true lets the password be sent as it is", () => {
      const option = "allow_cleartext_password"
      assert.equal(connect(`db/shop?${option}=true`).target.allowCleartextPassword, true)
      assert.equal("allowCleartextPassword" in connect(`db/shop?${option}=false`).target, false)
      assert.equal(fill(`db/shop?${option}=true`).allowCleartextPassword, true)
      assert.equal(fill("db/shop").allowCleartextPassword, false)
      assert.throws(() => connect(`db/shop?${option}=yes`), /must be true or false/)
    })

    test("a profile gets the defaults, and is told what it cannot keep", () => {
      const fields = fill("db.internal/shop?connect_timeout=5")
      assert.deepEqual(
        [fields.host, fields.port, fields.user, fields.sslMode, fields.left],
        ["db.internal", 3306, "ada", "prefer", ["connect_timeout"]],
      )
    })

    for (const [rest, message] of [
      ["eve:hunter2@db", /names no database/],
      ["eve:hunter2@db/", /names no database/],
      ["eve:hunter2@db:port/shop", /port in the connection URL/],
      ["eve:hunter2@db/shop?sslmod=require", /"sslmod" is not supported\. Use one of sslmode/],
      ["eve:hunter2@db/shop?sslmode=strong", /"sslmode" must be one of disable, prefer/],
      ["eve:hunter2@db/shop?sslmode=toString", /"sslmode" must be one of/],
      ["eve:hunter2@db/shop?sslmode=require&sslrootcert=system", /needs sslmode=verify-full/],
      ["eve:hunter2@db/shop?socket=mysql.sock", /whole path of a socket/],
      ["eve:hunter2@db/shop?connect_timeout=soon", /whole number of seconds/],
      ["eve:hunter2@db/shop?sslmode", /has no value/],
      ["eve:pass?hunter2@db/shop", /./],
    ] as const) {
      test(`a wrong URL is told without its password: ${rest}`, () => {
        for (const read of [connect, fill]) {
          assert.throws(
            () => read(rest),
            (error: Error) => {
              assert.match(error.message, message)
              assert.doesNotMatch(error.message, /hunter2/)
              return true
            },
          )
        }
      })
    }

    test("the texts about a password name the place where it is looked for", () => {
      assert.match(profile.passwordHelp, /MYSQL_PWD/)
      assert.match(profile.passwordElsewhere, /MYSQL_PWD/)
      assert.equal(profile.passwordPlace("environment"), "MYSQL_PWD")
      assert.doesNotMatch(profile.passwordHelp + profile.passwordElsewhere, /PGPASSWORD|pgpass/)
    })
  })
}

test("the password comes from MYSQL_PWD, and an empty one counts as unset", () => {
  assert.deepEqual(passwordIn({ MYSQL_PWD: "a" }), { password: "a", source: "environment" })
  assert.equal(passwordIn({ MYSQL_PWD: "" }), null)
  assert.equal(passwordIn({ PGPASSWORD: "a" }), null)
})

test("the server is described by its version, without what its package adds", () => {
  const described = (version: string) => ({ version, versionNumber: 0, encrypted: true })
  assert.equal(mysqlEngine.describeServer(described("8.4.13")), "MySQL 8.4.13")
  assert.equal(mysqlEngine.describeServer(described("8.0.36-0ubuntu0")), "MySQL 8.0.36")
  assert.equal(
    mariadbEngine.describeServer(described("11.8.10-MariaDB-ubu2404")),
    "MariaDB 11.8.10",
  )
})
