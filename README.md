# PostuiSQL

A PostgreSQL client for the terminal with vim-style keys. It is under construction: `docs/spec.md` describes where it is going.

## Install

On macOS and Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/Kittease/PostuiSQL/main/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/Kittease/PostuiSQL/main/install.ps1 | iex
```

This installs the latest release in `~/.local/bin`, or in `%LOCALAPPDATA%\Programs\PostuiSQL` on Windows, and says how to add that directory to your `PATH` when it is missing. It needs macOS 14, a Linux with glibc 2.31 (not Alpine), or Windows on x64. Run it again to update.

Set `POSTUISQL_VERSION` to install another version, such as a pre-release, and `POSTUISQL_INSTALL_DIR` to install in another directory:

```sh
curl -fsSL https://raw.githubusercontent.com/Kittease/PostuiSQL/main/install.sh | POSTUISQL_VERSION=1.2.3-rc.1 sh
```

## Development database

You need Docker, with Compose. The server runs PostgreSQL 18 and holds an example shop.

```sh
npm run db:up       # start the server and load the seed
npm run db:psql     # open psql on the shop database
npm run db:reset    # put the shop database back to the seed
npm run db:down     # stop the server and keep its data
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

The seed is loaded once into a template database, `seed_<hash>`, named after the content of `seed/`. After you change a file, `npm run db:reset` or `npm run test:int` loads the new version beside the old one, so other checkouts are not disturbed.

### Integration tests

`npm run test:int` runs the `*.int.test.ts` files against the server. Each file gets its own copy of the seed, dropped at the end:

```ts
import { createTestDatabase } from "../helpers/db.ts"

const db = createTestDatabase()

test("counts the events", () => {
  assert.equal(db.psql("SELECT count(*) FROM audit.events"), "1000000")
})
```

`db.url()` returns the connection URL of the copy, and `db.url("readonly")` the same for the read-only role. Never write to `shop` from a test.
