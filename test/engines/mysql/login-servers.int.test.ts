// A file gets the servers of `test/helpers/login-servers.ts` as if they were new, whatever the one
// before it did, or left open.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { type LoginServer, onEach, useLoginServers } from "../../helpers/login-servers.ts"

/** How many sessions sleep. */
const sleeping = `SELECT COUNT(*) FROM information_schema.processlist
  WHERE info LIKE 'SELECT SLEEP%'`

/** The folder where a server writes the files of `INTO OUTFILE`. */
function folderOf({ version }: LoginServer): string {
  return version.isMariaDb ? "/tmp" : "/var/lib/mysql-files"
}

/** What a test can change, each on a line. */
function stateOf(server: LoginServer): string {
  const sql = `SHOW DATABASES;
    SELECT user, host FROM mysql.user ORDER BY 1, 2;
    SELECT @@global.sql_mode, @@global.max_connections, @@global.local_infile;
    ${sleeping};`
  return `${server.run(sql)}\n${server.shell(`ls ${folderOf(server)}`)}`
}

const states = new Map<string, string>()

describe("a file that changes everything", () => {
  const servers = useLoginServers()

  test("finds servers without a database of its own", async () => {
    await onEach(servers, async (server) => {
      const before = stateOf(server)
      assert.doesNotMatch(before, /shop|written/)
      states.set(server.version.image, before)
      const persist = server.version.isMariaDb ? "GLOBAL" : "PERSIST"
      server.run(`CREATE DATABASE shop;
        CREATE DATABASE \`odd \`\` name\`;
        CREATE TABLE shop.t (id INT PRIMARY KEY);
        CREATE USER 'o''dd'@'%' IDENTIFIED BY 'x';
        SET GLOBAL sql_mode = 'ANSI,NO_BACKSLASH_ESCAPES';
        SET ${persist} max_connections = 99;
        SET GLOBAL local_infile = 1 - @@global.local_infile;
        SELECT 1 INTO OUTFILE '${folderOf(server)}/written.txt';`)
      // A session that keeps a table locked, and does not end by itself.
      const client = server.version.isMariaDb ? "mariadb" : "mysql"
      const lock = "BEGIN; INSERT INTO shop.t VALUES (1); SELECT SLEEP(600)"
      server.shell(
        `MYSQL_PWD='root secret' nohup ${client} --user=root --execute='${lock}' > /dev/null 2>&1 &`,
      )
      const end = Date.now() + 60_000
      while (!/^1$/m.test(server.run(sleeping))) {
        assert.ok(Date.now() < end, "The session did not start.")
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      assert.notEqual(stateOf(server), before)
    })
  })
})

describe("the file after it", () => {
  const servers = useLoginServers()

  test("finds them as they were", async () => {
    await onEach(servers, async (server) => {
      assert.equal(stateOf(server), states.get(server.version.image))
    })
  })
})
