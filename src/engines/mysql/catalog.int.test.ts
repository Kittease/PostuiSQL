// The catalog of what the seed does not have, on two versions of MySQL and two of MariaDB, which this
// file has for itself. `test/engines/mysql/catalog-checks.ts` reads the seed.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { errorOf, readValue, same } from "../../../test/helpers/connection.ts"
import {
  type LoginServer,
  onEach,
  rootPassword,
  useLoginServers,
} from "../../../test/helpers/login-servers.ts"
import { timeLimit } from "../../../test/helpers/speed.ts"
import {
  type CatalogService,
  type CatalogSnapshot,
  type Connection,
  type Dialect,
  RefusedError,
  type Relation,
  type RelationDetail,
} from "../../core/index.ts"
import { splitStatements } from "../../sql/statements.ts"
import * as mariadb from "../mariadb/catalog.ts"
import { mariadbDialect } from "../mariadb/dialect.ts"
import * as mysql from "./catalog.ts"
import { openConnection } from "./client/connection.ts"
import { mysqlDialect } from "./dialect.ts"
import { MysqlError } from "./errors.ts"

const objects = `
CREATE TABLE parents (a INT, b INT, PRIMARY KEY (b, a));
CREATE TABLE odd (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  z INT(5) UNSIGNED ZEROFILL DEFAULT 42,
  quoted VARCHAR(40) DEFAULT 'it''s \\\\ "q" \`b\`',
  two_lines VARCHAR(40) DEFAULT 'a\\nb',
  word_null VARCHAR(10) DEFAULT 'NULL',
  nothing VARCHAR(10) NOT NULL DEFAULT '',
  number_text VARCHAR(10) DEFAULT '12',
  bits BIT(3) DEFAULT b'101',
  bytes VARBINARY(4) DEFAULT 'ab',
  day DATE DEFAULT '2026-01-02',
  moment TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  computed VARCHAR(40) DEFAULT (CONCAT('a\\'b', 'c\\\\d', 'é')),
  details JSON DEFAULT (JSON_OBJECT('k', 'v')),
  kind ENUM('it''s', 'a,b', 'c\\\\d', 'é') DEFAULT 'it''s',
  doubtful ENUM('🐬', 'x'),
  twice VARCHAR(50) GENERATED ALWAYS AS (CONCAT(quoted, '\\'x\\\\')) VIRTUAL,
  kept INT GENERATED ALWAYS AS (a * 2) STORED,
  place POINT NOT NULL,
  words TEXT,
  a INT,
  b INT,
  PRIMARY KEY (id),
  UNIQUE KEY pair (b, a DESC),
  UNIQUE KEY prefix (quoted(5), a),
  KEY \`odd \`\`key\` (words(10)),
  FULLTEXT KEY by_word (words),
  SPATIAL KEY places (place),
  CONSTRAINT \`the check\` CHECK (quoted <> 'it\\'s \\\\ (é' AND z > 0)
) DEFAULT CHARSET utf8mb4;
CREATE TABLE links (
  a INT,
  b INT,
  c INT,
  KEY pair (b, a),
  KEY one (c),
  CONSTRAINT both_columns FOREIGN KEY (b, a) REFERENCES parents (b, a)
    ON UPDATE CASCADE ON DELETE SET NULL
);
CREATE TABLE names (id INT PRIMARY KEY, parent INT,
  CONSTRAINT up FOREIGN KEY (parent) REFERENCES names (id) ON DELETE CASCADE);
CREATE TABLE Names (id INT PRIMARY KEY, other INT UNIQUE);
CREATE TABLE gone (a INT);
CREATE VIEW broken AS SELECT a FROM gone;
DROP TABLE gone;
CREATE VIEW seen AS SELECT id, words FROM odd;
CREATE TABLE days (id INT, day DATE, PRIMARY KEY (id, day)) PARTITION BY HASH (id) PARTITIONS 3;
DELIMITER //
CREATE TRIGGER \`odd trigger\` BEFORE INSERT ON odd FOR EACH ROW
BEGIN
  IF NEW.a IS NULL THEN SET NEW.a = 1; END IF;
  SET NEW.words = 'é "x" \\\\ \\'y\\'; $$';
END
//
DELIMITER ;
CREATE TRIGGER a_second BEFORE INSERT ON odd FOR EACH ROW SET NEW.b = NEW.a + 1;
`

const oddColumns: readonly string[] = [
  "id: int unsigned, by-default",
  "z: int(5) unsigned zerofill, 00042",
  "quoted: varchar(40), 'it''s \\\\ \"q\" `b`'",
  "two_lines: varchar(40), 'a\\nb'",
  "word_null: varchar(10), 'NULL'",
  "nothing: varchar(10), ''",
  "number_text: varchar(10), '12'",
  "bits: bit(3), b'101'",
  "bytes: varbinary(4), x'6162'",
  "day: date, '2026-01-02'",
  "moment: timestamp(3), CURRENT_TIMESTAMP(3)",
  "computed: varchar(40), concat('a\\'b','c\\\\d','é')",
  "details: json, json_object('k','v')",
  "kind: enum('it''s','a,b','c\\\\d','é'), 'it''s'",
  "doubtful: enum('?','x')",
  "twice: varchar(50), generated",
  "kept: int, generated",
  "place: point",
  "words: text",
  "a: int",
  "b: int",
]

/** The columns of `odd` on a server: older versions of MariaDB write bytes as a text. */
function oddColumnsOf({ version }: LoginServer): readonly string[] {
  return version.image === "mariadb:10.11"
    ? oddColumns.map((column) => column.replace("x'6162'", "'ab'"))
    : oddColumns
}

const oddIndexes: readonly string[] = [
  "btree PRIMARY KEY (id)",
  "fulltext CREATE FULLTEXT INDEX by_word ON things.odd (words)",
  "btree CREATE INDEX `odd ``key` ON things.odd (words(10))",
  "btree CREATE UNIQUE INDEX pair ON things.odd (b, a DESC)",
  "spatial CREATE SPATIAL INDEX places ON things.odd (place)",
  "btree CREATE UNIQUE INDEX prefix ON things.odd (quoted(5), a)",
]

function dialectOf({ version }: LoginServer): Dialect {
  return version.isMariaDb ? mariadbDialect : mysqlDialect
}

function catalogOf({ version }: LoginServer): CatalogService {
  return version.isMariaDb ? mariadb.createCatalogService() : mysql.createCatalogService()
}

interface Login {
  readonly user: string
  readonly password: string
  readonly database: string
}

const root: Login = { user: "root", password: rootPassword, database: "things" }

async function withConnection(
  server: LoginServer,
  use: (connection: Connection, catalog: CatalogService) => Promise<void>,
  login: Login = root,
): Promise<void> {
  const connection = await openConnection(
    {
      host: "localhost",
      port: server.port,
      database: login.database,
      user: login.user,
      sslMode: "require",
      sslRootCert: null,
      readOnly: false,
    },
    login.password,
    { dialect: dialectOf(server), allowCleartextPassword: true, timeoutMs: 120_000 },
  )
  try {
    await use(connection, catalogOf(server))
  } finally {
    await connection.close()
  }
}

function find(snapshot: CatalogSnapshot, name: string, schema = "things"): Relation {
  const found = snapshot.relations.find(
    (relation) => relation.schema === schema && relation.name === name,
  )
  assert.ok(found, `${schema}.${name} is not in the snapshot`)
  return found
}

function describeColumns({ columns }: Relation): readonly string[] {
  return columns.map(({ name, typeName, identity, generated, defaultValue }) =>
    [
      `${name}: ${typeName}`,
      ...(identity === null ? [] : [identity]),
      ...(generated ? ["generated"] : []),
      ...(defaultValue === null ? [] : [defaultValue]),
    ].join(", "),
  )
}

function describeIndexes({ indexes }: RelationDetail): readonly string[] {
  return indexes.map(({ method, definition }) => `${method} ${definition}`)
}

describe("the catalog", () => {
  const servers = useLoginServers((server) => {
    server.run(`SET NAMES utf8mb4;
      CREATE DATABASE things CHARACTER SET utf8mb4;
      CREATE DATABASE copy CHARACTER SET utf8mb4;
      USE things;
      ${objects}`)
  })

  test("writes the types and the defaults the same way on every server", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection, catalog) => {
        const snapshot = await catalog.snapshot(connection)
        const odd = find(snapshot, "odd")
        same(describeColumns(odd), oddColumnsOf(server))
        same(
          odd.columns.filter(({ nullable }) => !nullable).map(({ name }) => name),
          ["id", "nothing", "moment", "place"],
        )
        same(odd.primaryKey?.columns, ["id"])
        same(
          odd.uniqueKeys.map(({ name, columns }) => `${name} ${columns.join(" ")}`),
          ["pair b a", "prefix quoted a"],
        )
      })
    })
  })

  test("has the numbers of the results, which then tell the labels", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection, catalog) => {
        const odd = find(await catalog.snapshot(connection), "odd")
        const { fields } = await connection.execute("SELECT * FROM odd", [])
        same(
          fields.map(({ name, tableOid, columnNumber, typeOid }) =>
            [name, tableOid, columnNumber, typeOid].join(" "),
          ),
          odd.columns.map(({ name, number, typeOid }) =>
            [name, odd.oid, number, typeOid].join(" "),
          ),
        )
      })
    })
  })

  test("writes defaults that give what the column gives", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection, catalog) => {
        const odd = find(await catalog.snapshot(connection), "odd")
        await connection.query(
          "INSERT INTO odd (a, b, place) VALUES (7, 7, ST_GeomFromText('POINT(1 2)'))",
        )
        for (const { name, defaultValue } of odd.columns) {
          if (defaultValue !== null && name !== "moment") {
            const sql = `SELECT COUNT(*) FROM odd WHERE \`${name}\` = ${defaultValue}`
            same(await readValue(connection, sql), "1")
          }
        }
        await connection.query("DELETE FROM odd")
      })
    })
  })

  test("has the foreign keys, to other databases too", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection, catalog) => {
        await connection.query(`CREATE DATABASE \`other db\`;
          CREATE TABLE \`other db\`.targets (id INT PRIMARY KEY);
          ALTER TABLE links ADD CONSTRAINT elsewhere
            FOREIGN KEY (c) REFERENCES \`other db\`.targets (id) ON DELETE RESTRICT`)
        const { foreignKeys } = await catalog.snapshot(connection)
        // Before the checks, which can fail: a database that another one refers to cannot be dropped,
        // so the next file would not have clean servers.
        await connection.query(
          "ALTER TABLE links DROP FOREIGN KEY elsewhere; DROP DATABASE `other db`",
        )
        same(
          foreignKeys
            .filter(({ from }) => from.schema === "things")
            .map((key) =>
              [
                `${key.name}: ${key.from.name} (${key.columns.join(", ")})`,
                `${key.to.schema}.${key.to.name} (${key.referencedColumns.join(", ")})`,
                key.onUpdate,
                key.onDelete,
              ].join(", "),
            ),
          [
            "both_columns: links (b, a), things.parents (b, a), cascade, set-null",
            "elsewhere: links (c), other db.targets (id), no-action, no-action",
            "up: names (parent), things.names (id), no-action, cascade",
          ],
        )
      })
    })
  })

  test("tells apart two tables whose names differ by their case", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection, catalog) => {
        const snapshot = await catalog.snapshot(connection)
        same(describeColumns(find(snapshot, "names")), ["id: int", "parent: int"])
        same(describeColumns(find(snapshot, "Names")), ["id: int", "other: int"])
        same(find(snapshot, "names").uniqueKeys.length, 0)
        same(find(snapshot, "Names").uniqueKeys.length, 1)
        const detail = await catalog.detail(connection, { schema: "things", name: "Names" })
        same(describeIndexes(detail), [
          "btree PRIMARY KEY (id)",
          "btree CREATE UNIQUE INDEX other ON things.Names (other)",
        ])
      })
    })
  })

  test("lists the tables and the views, and nothing else", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection, catalog) => {
        await connection.query("CREATE TEMPORARY TABLE passing (id INT)")
        if (server.version.isMariaDb) {
          await connection.query("CREATE OR REPLACE SEQUENCE numbers")
        }
        const snapshot = await catalog.snapshot(connection)
        same(
          snapshot.relations
            .filter(({ schema }) => schema === "things")
            .map(({ kind, name }) => `${kind} ${name}`),
          [
            "table Names",
            "view broken",
            "table days",
            "table links",
            "table names",
            "table odd",
            "table parents",
            "view seen",
          ],
        )
        same(describeColumns(find(snapshot, "seen")), ["id: int unsigned, 0", "words: text"])
        // Its table is gone.
        same(find(snapshot, "broken").columns.length, 0)
      })
    })
  })

  test("has the indexes, the checks and the triggers", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection, catalog) => {
        const detail = await catalog.detail(connection, { schema: "things", name: "odd" })
        same(describeIndexes(detail), oddIndexes)
        const condition = server.version.isMariaDb
          ? "`quoted` <> 'it\\'s \\\\ (é' and `z` > 0"
          : "(`quoted` <> 'it\\'s \\\\ (é') and (`z` > 0)"
        same(
          detail.checks.map(({ name, definition }) => `${name}: ${definition}`),
          [`the check: CHECK (${condition})`],
        )
        same(
          detail.triggers.map(({ name }) => name),
          ["a_second", "odd trigger"],
        )
        const [second, first] = detail.triggers
        assert.match(
          second?.definition ?? "",
          /^CREATE TRIGGER a_second BEFORE INSERT ON `?odd`? FOR EACH ROW SET NEW\.b = NEW\.a \+ 1$/,
        )
        assert.match(first?.definition ?? "", /^CREATE TRIGGER `odd trigger` BEFORE INSERT ON /)
        assert.ok(first?.definition.includes(`SET NEW.words = 'é "x" \\\\ \\'y\\'; $$'`))
        // A view has nothing of this.
        const view = await catalog.detail(connection, { schema: "things", name: "seen" })
        same([view.indexes.length, view.checks.length, view.triggers.length], [0, 0, 0])
      })
    })
  })

  test("says what only one of the two servers has", async () => {
    await onEach(servers, async (server) => {
      const { isMariaDb } = server.version
      await withConnection(server, async (connection, catalog) => {
        await connection.query(
          isMariaDb
            ? `CREATE TABLE own (a INT, v VARCHAR(9) CHECK (json_valid(v)), t LONGTEXT,
                 KEY hidden (a) IGNORED, CONSTRAINT whole CHECK (json_valid(t)))`
            : `CREATE TABLE own (a INT, v VARCHAR(9),
                 KEY hidden (a) INVISIBLE, UNIQUE KEY computed ((lower(v)), a),
                 CONSTRAINT later CHECK (a > 0) NOT ENFORCED)`,
        )
        const own = find(await catalog.snapshot(connection), "own")
        const detail = await catalog.detail(connection, { schema: "things", name: "own" })
        const checks = detail.checks.map(({ name, definition }) => `${name}: ${definition}`)
        // A key on an expression does not find a row by its columns.
        same(own.uniqueKeys.length, 0)
        if (isMariaDb) {
          same(describeColumns(own), ["a: int", "v: varchar(9)", "t: longtext"])
          same(describeIndexes(detail), ["btree CREATE INDEX hidden ON things.own (a) IGNORED"])
          same(checks, ["v: CHECK (json_valid(`v`))", "whole: CHECK (json_valid(`t`))"])
        } else {
          same(describeIndexes(detail), [
            "btree CREATE UNIQUE INDEX computed ON things.own ((lower(`v`)), a)",
            "btree CREATE INDEX hidden ON things.own (a) INVISIBLE",
          ])
          same(checks, ["later: CHECK (`a` > 0) NOT ENFORCED"])
        }
        // The results agree with the catalog on what is JSON.
        const { fields } = await connection.execute("SELECT * FROM own", [])
        same(
          fields.map(({ typeOid }) => typeOid),
          own.columns.map(({ typeOid }) => typeOid),
        )
        await connection.query("DROP TABLE own")
      })
    })
  })

  test("writes SQL that creates the same table again", async () => {
    await onEach(servers, async (server) => {
      const dialect = dialectOf(server)
      const ddlOf = async (database: string) => {
        let ddl = ""
        await withConnection(
          server,
          async (connection, catalog) => {
            ddl = await catalog.ddl(connection, { schema: database, name: "odd" })
          },
          { user: root.user, password: root.password, database },
        )
        return ddl
      }
      const ddl = await ddlOf("things")
      assert.ok(ddl.endsWith("\n"))
      // The table, then its triggers in the order that they run.
      const statements = splitStatements(ddl, dialect).map(({ text }) => text)
      same(statements.length, 3)
      assert.match(statements[0] ?? "", /^CREATE TABLE `odd` \(/)
      assert.match(statements[1] ?? "", /TRIGGER `odd trigger`[\s\S]*END$/)
      assert.match(statements[2] ?? "", /TRIGGER `?a_second`?/)
      await withConnection(
        server,
        async (connection) => {
          for (const statement of statements) {
            await connection.query(statement)
          }
        },
        { user: root.user, password: root.password, database: "copy" },
      )
      same(await ddlOf("copy"), ddl)
      server.run("DROP TABLE copy.odd")
      // The program of the server reads it too.
      server.run(`SET NAMES utf8mb4; USE copy; ${ddl}`)
      same(await ddlOf("copy"), ddl)
    })
  })

  test("writes the SQL of a view, and refuses what does not exist", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection, catalog) => {
        const ddl = await catalog.ddl(connection, { schema: "things", name: "seen" })
        assert.match(ddl, /^CREATE .*VIEW `seen` AS select [^;]*;\n$/)
        const missing = { schema: "things", name: "missing ' \\ `" }
        for (const answer of [
          catalog.detail(connection, missing),
          catalog.ddl(connection, missing),
        ]) {
          const error = await errorOf(answer)
          assert.ok(error instanceof MysqlError, String(error))
          same(error.code, "1146")
        }
      })
    })
  })

  test("reads again after a refresh only", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection, catalog) => {
        const has = (snapshot: CatalogSnapshot) =>
          snapshot.relations.some(({ name }) => name === "fresh")
        same(has(await catalog.snapshot(connection)), false)
        await connection.query("CREATE TABLE fresh (id INT)")
        same(has(await catalog.snapshot(connection)), false)
        same(has(await catalog.refresh(connection)), true)
        await connection.query("DROP TABLE fresh")
      })
    })
  })

  test("counts the rows of the moment, and no other database is asked for", async () => {
    await onEach(servers, async (server) => {
      await withConnection(server, async (connection, catalog) => {
        await connection.query("CREATE TABLE counted (id INT PRIMARY KEY)")
        // Nobody knows yet that it is empty.
        same(find(await catalog.snapshot(connection), "counted").estimatedRows, null)
        await connection.query("INSERT INTO counted VALUES (1), (2), (3)")
        // By default, MySQL would say 0 for a day.
        same(find(await catalog.refresh(connection), "counted").estimatedRows, 3)
        await connection.query("DROP TABLE counted")
        const error = await errorOf(catalog.databases(connection))
        assert.ok(error instanceof RefusedError, String(error))
      })
    })
  })

  test("reads what an account may see, without a current database", async () => {
    await onEach(servers, async (server) => {
      server.run(`CREATE USER reader IDENTIFIED BY 'reader';
        GRANT SELECT ON things.odd TO reader`)
      const login: Login = { user: "reader", password: "reader", database: "" }
      const columns = oddColumnsOf(server)
      await withConnection(
        server,
        async (connection, catalog) => {
          const snapshot = await catalog.snapshot(connection)
          same([snapshot.database, ...snapshot.searchPath], [""])
          same(
            snapshot.schemas.filter(({ system }) => !system).map(({ name }) => name),
            ["things"],
          )
          same(
            describeColumns(find(snapshot, "odd")),
            // MariaDB shows the checks to who can read the whole database: without them, JSON is the
            // text that it is stored as.
            server.version.isMariaDb
              ? columns.map((column) => column.replace("details: json", "details: longtext"))
              : columns,
          )
          // The triggers need a privilege of their own.
          const detail = await catalog.detail(connection, { schema: "things", name: "odd" })
          same(describeIndexes(detail), oddIndexes)
          same(detail.triggers.length, 0)
        },
        login,
      )
    })
  })

  test("reads a thousand tables quickly", async () => {
    await onEach(servers, async (server) => {
      const tables = Array.from(
        { length: 1000 },
        (_, index) => `CREATE TABLE many.t${index} (id INT PRIMARY KEY, a INT, b TEXT, KEY (a));`,
      )
      server.run(`CREATE DATABASE many; ${tables.join("\n")}`)
    })
    // One after the other, once no server creates tables any more: that is what would be measured.
    for (const server of servers) {
      await withConnection(server, async (connection, catalog) => {
        await catalog.snapshot(connection)
        const started = Date.now()
        const snapshot = await catalog.refresh(connection)
        const elapsed = Date.now() - started
        same(snapshot.relations.filter(({ schema }) => schema === "many").length, 1000)
        assert.ok(elapsed < timeLimit(2000), `${server.version.image}: ${elapsed} ms`)
      })
      server.run("DROP DATABASE many")
    }
  })
})
