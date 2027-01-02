# Contributing

Bug reports, ideas and pull requests are welcome on [GitHub](https://github.com/Kittease/PostuiSQL/issues). For anything larger than a fix, open an issue first, so that we agree on what to build.

In a bug report, give the output of `postuisql --version`, your system and terminal, the version of the server, and the keys or the command that lead to the problem. Remove passwords and private data from what you paste.

## Run it from the source

You need Node 24 or later.

```sh
git clone https://github.com/Kittease/PostuiSQL.git
cd PostuiSQL
npm ci
npm run dev -- --demo   # the interface on sample data, without a server
```

Whatever follows `--` goes to PostuiSQL: `npm run dev -- profiles list`.

To make the native executable, run `npm run build`, which writes `dist/postuisql`. It needs a C compiler: `clang` on macOS and Linux, `zig` on Windows.

## Before you start

- [spec.md](spec.md) holds the product decisions, the architecture and the rules of the native build.
- [CLAUDE.md](../CLAUDE.md) holds the rules of the code and the form of commits. It is written for AI agents, but everything outside of the parts about the board and the tickets applies to everyone.
- `prototype/` is the layout the interface follows: `node prototype/app.ts`.

## Checks

```sh
npm run verify      # every check but the integration tests and the guards, as CI does
npm run test:int    # the tests that need the development database
npm run test:e2e    # only the scenarios of test/e2e/, in less than a minute
npm run test:engine -- postgresql   # only the tests of that engine: also sqlite, which needs no server
npm run format      # fix the format
```

`npm run verify` runs the linter, the type checker, the tests, the native check, the build, and a short run of the executable. While you work, one step is often enough: `npm test`, or `node --test src/sql/format.test.ts` for one file.

To run the checks of several checkouts at the same time on one machine, set `POSTUISQL_JOBS` and `POSTUISQL_SLOTS`, explained in `scripts/limits.ts`: they limit how many tests and compiles run at once.

`npm run test:engine -- mysql` also starts four servers of its own, for about 2 GB, and removes them at the end. Only one run has them at a time: another one says that it waits.

`npm run bench` builds the executable and measures its start, its frames and its memory against the budgets in [spec.md](spec.md). It needs the development database, and a machine that does little else.

Two guards protect what PostgreSQL users have since `v0.1.0`, as [spec.md](spec.md) explains:

```sh
npm run guard         # the executable is not slower, larger or hungrier
npm run guard:tests   # no test, snapshot, key or command of that version changed
```

Both need the tag: `git fetch origin tag v0.1.0`.

Run `npm run guard` when you change a file under `src/` other than a test, and put the table it prints in your pull request. CI cannot judge speed: its machines differ from one run to the next and share their processors with others. So CI does not run this guard, and gives the tests that compare a time limits 20 times longer: a smaller slowdown passes there.

The guard needs the development database. Times of two machines cannot be compared, so it only judges on a machine listed in `test/guard/speed.json`: on another one it stops and says so. Run `npm run guard -- --record` there first, which measures `v0.1.0` and adds your machine to that file. When the guard names something worse, make it faster or smaller. Do not raise a tolerance or record the reference again.

CI runs `npm run guard:tests`. When you change a test for a good reason, say it: `npm run guard:tests -- --approve "<reason>" "<part of the name of the test>"`, and commit `test/guard/approved.json`.

The build reads `usage/`, a record of what runs most in PostuiSQL, so that only this is compiled for speed and the executable stays small. You do not need to record it again. Before a release, `npm run record:usage` does, on macOS or Linux, with the three servers below.

### Tests of one system

Some tests only run on one system, so a change can break them while every check passes on your machine:

| System | Tests | What they look at |
| --- | --- | --- |
| Windows | `test/windows-console.int.test.ts` | the interface of `--demo` in the console: its keys, its focus and its hints |
| Windows | `test/program-search.test.ts`, two cases | the PowerShell and the `cmd.exe` that PostuiSQL starts |
| Windows | `test/install.test.ts`, the cases with Windows PowerShell or the registry | `install.ps1` |
| Linux | `test/archive.test.ts`, one case | the refusal to pack for Windows there |
| macOS | `src/config/secrets.int.test.ts`, one case | the keychain, read by the `security` command |

`src/config/clipboard.int.test.ts` and the rest of `src/config/secrets.int.test.ts` run with the tools of the system they are on. Windows skips what needs a terminal made by the `script` command, signals, or the permissions and links of files.

Only CI runs all of them: a ticket that changes what these files look at asks for a CI run before it is merged.

## Documentation

| File | Where it comes from |
| --- | --- |
| [keys.md](keys.md) and [cli.md](cli.md) | `npm run docs`, before a release |
| [config.md](config.md) | `npm run docs -- docs/config.md`, when a setting changes |
| The drawings and messages of [layout.md](layout.md) | `npm run docs -- docs/layout.md`, when the interface or the text around them changes |
| The rest of [layout.md](layout.md), the [README](../README.md), [files.md](files.md), [faq.md](faq.md), [terminals.md](terminals.md) and this file | Written by hand |

`test/user-docs.test.ts` checks the files written by hand and the drawings of `layout.md`, which `scripts/layout-doc.ts` makes with the app: their keys and commands exist, their example files have no mistake, the links between documents lead somewhere, and the pictures of the README have a text for those who cannot see them. Write keys as `<kbd>gg</kbd>`, with the names that the help shows, so that it finds them.

## Development database

You need Docker, with Compose. The server runs PostgreSQL 18 and holds an example shop.

```sh
npm run db:up       # start the server and load the seed
npm run db:psql     # open psql on the shop database
npm run db:reset    # put the shop database back to the seed
npm run db:down     # stop it, with those of MySQL and MariaDB, and keep the data
```

`db:up` and `db:reset` take the id of an engine, as in `npm run db:up -- mysql`. Without one they are for PostgreSQL. `npm run db:up -- sqlite` needs no Docker: it writes the shop in a file of the temporary directory of your system, and prints the URL that opens it. MySQL and MariaDB have a server for the work on their engines, which starts only when you name it:

| Engine | Server | Port | Memory |
| --- | --- | --- | --- |
| `mysql` | MySQL 8.4 | `54330` | about 500 MB |
| `mariadb` | MariaDB 11.8 | `54331` | about 250 MB |

Their accounts are `postuisql`, which can do everything, and `readonly`. The password of each is its name. To open the client of one of them:

```sh
docker compose exec mysql mysql -upostuisql -ppostuisql shop
docker compose exec mariadb mariadb -upostuisql -ppostuisql shop
```

To open the shop of each server in PostuiSQL:

```sh
npm run dev -- postgres://postuisql:postuisql@127.0.0.1:54329/shop
npm run dev -- "mysql://postuisql:postuisql@127.0.0.1:54330/shop?allow_cleartext_password=true"
npm run dev -- mariadb://postuisql:postuisql@127.0.0.1:54331/shop
```

The server of MySQL has a certificate that proves nothing, and asks for the password itself: [the option of the URL](faq.md#mysql-asks-for-the-password-itself-what-does-it-mean) lets it be sent.

The integration tests also start SSH servers of their own in front of these databases, and need the `ssh` program. To try one yourself, give it your public key, and write `ssh = "tunnel@127.0.0.1:54332"` in a profile whose host and port are `postgres` and `5432`:

```sh
SSH_KEY="$(cat ~/.ssh/id_ed25519.pub)" docker compose --profile ssh up --detach --no-deps ssh
```

`db:reset` discards everything you changed in `shop` and closes the sessions that use it. To delete the data of the server as well, run `npm run db:down -- --volumes`.

| | |
| --- | --- |
| Host and port | `127.0.0.1`, port `54329` |
| Database | `shop` |
| Superuser | `postuisql`, password `postuisql` |
| Read-only role | `readonly`, password `readonly` |
| URL | `postgres://postuisql:postuisql@127.0.0.1:54329/shop` |

The server accepts connections from your machine only. All checkouts and worktrees of the repository share it.

### Seed

The files in `seed/` run in alphabetical order. They always produce the same rows: compute values from the row number, never with `random()` or `now()`.

| Relation | Rows | What it is for |
| --- | --- | --- |
| `customers` | 2,000 | uuid, domain, array, nullable jsonb |
| `products` | 40 | enum, numeric, interval, bytea, generated column |
| `orders` | 20,000 | foreign key, triggers that set `updated_at` and write to `audit.events` |
| `order_items` | 50,000 | two foreign keys, generated column |
| `order_lines` | 5,000 | composite primary key |
| `order_line_returns` | 200 | composite foreign key |
| `newsletter_signups` | 100 | no primary key, identical rows |
| `"Odd Names"` | 2 | identifiers that need quoting |
| `type_samples` | 5 | null, empty and extreme values of each type |
| `v_monthly_revenue` | 12 | view |
| `mv_product_sales` | 40 | materialized view |
| `audit.events` | 1,000,000 | large table |

`seed/mysql/` has the same shop for MySQL and MariaDB, with the same rows. `audit.events` is in a second database, `shop_audit`. There is no materialized view, and `type_samples` has the types of those servers.

`seed/sqlite/` has it for SQLite, all in one file: `audit.events` is `events` there. It also has what only SQLite does: a table without `rowid`, a `STRICT` one and a full-text search. To change a row of the shop, change it in the three seeds.

`seed/.postuisql/queries/` has a sample snippet for this database, with a chart.

The seed is loaded once into a template database, `seed_<hash>`, named after the content of `seed/`. After you change a file, `npm run db:reset` or `npm run test:int` loads the new version beside the old one, so other checkouts are not disturbed.

### Integration tests

`npm run test:int` runs the `*.int.test.ts` files against the server, without those of the other engines, which `npm run test:engine` runs. Each file gets its own copy of the seed, dropped at the end:

```ts
import { createTestDatabase } from "../helpers/db.ts"

const db = createTestDatabase()

test("counts the events", () => {
  assert.equal(db.psql("SELECT count(*) FROM audit.events"), "1000000")
})
```

`db.url()` returns the connection URL of the copy, and `db.url("readonly")` the same for the read-only role. Never write to `shop` from a test.

Roles belong to the whole server, which other runs use at the same time. A test that needs one calls `db.createRole()`, which gives it a name of its own and drops it after the database.

`test/engines/checks.ts` has what every engine must do, and the folder of each engine beside it runs it there, as `test/engines/postgresql/` does on PostgreSQL. [spec.md](spec.md) says what another engine needs, in "Tests of the engines".

`test/e2e/` holds the scenarios: someone at the keyboard, from the connection to what is left in the database, at 80x24 and at 160x50. One of them opens the native executable in a terminal, with the `script` command: Windows has none, so it is skipped there. `nativeApp` of `test/helpers/native-app.ts` builds that executable, once for all the test files of a run. `npm run test:int` runs them with the others, and `npm run test:e2e` runs them alone. `test/helpers/scenario.ts` has what they share.
