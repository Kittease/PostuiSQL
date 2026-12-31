<p align="center">
  <img src="assets/logo/logo-animated.svg" width="160" height="160" alt="The PostuiSQL logo: an elephant whose eyes are a prompt and a blinking cursor">
</p>

# PostuiSQL

A PostgreSQL client for the terminal with vim-style keys. Browse your tables, write SQL, keep queries and reports as files beside your code, and give scripts and AI agents a command line that only reads unless you say otherwise.

<!-- The picture is written by npm run docs. Do not edit it. -->

```text
╭─ 1 Profiles ───────────────╮╭─ 5 SQL · orders ───────────────────────────────────────────────────╮
│ ● shop-local          repo ││ 1   SELECT * FROM public.orders;                                   │
│ ○ shop-staging        repo ││                                                                    │
│ ○ shop-prod        RO user ││                                                                    │
│                            ││                                                                    │
│                            ││                                                                    │
│                            ││                                                                    │
│                            │╰────────────────────────────────────────────────────────────────────╯
│                            │╭─ 6  Results  Structure  Chart  Explain  Relations ─────────────────╮
│                            ││   ◻ id pk  customer_id fk  status      total  currency  items      │
│                            ││   ◻  1064            19 →  paid       348.54  EUR       {"qty":4,… │
│                            ││   ◻  1063            13 →  refunded   354.86  USD       {"qty":1,… │
│                            ││   ◻  1062            17 →  refunded   310.49  USD       {"qty":3,… │
│                            ││   ◻  1061            20 →  cancelled  484.51  EUR       {"qty":1,… │
│                            ││   ◻  1060             3 →  refunded   346.25  EUR       {"qty":3,… │
│                            ││   ◻  1059            11 →  cancelled  396.07  USD       {"qty":3,… │
╰────────────────────────────╯│   ◻  1058             4 →  paid       400.91  EUR       {"qty":1,… │
╭─ 2 Schema ─────────────────╮│   ◻  1057            10 →  paid       228.27  USD       {"qty":4,… │
│ ▾ public                   ││   ◻  1056             9 →  paid       365.85  EUR       {"qty":4,… │
╰────────────────────────────╯│   ◻  1055             8 →  refunded   177.76  EUR       {"qty":2,… │
╭─ 3 Changes ────────────────╮│   ◻  1054            22 →  paid        39.63  EUR       {"qty":3,… │
│ Nothing queued             ││   ◻  1053            17 →  paid        49.27  EUR       {"qty":1,… │
╰────────────────────────────╯│   ◻  1052            24 →  pending    384.60  EUR       {"qty":3,… │
╭─ 4 Queries & reports ──────╮│   ◻  1051            16 →  paid       496.87  USD       {"qty":4,… │
│ ◇ pending-orders           ││   ◻  1050            16 →  shipped    331.04  EUR       {"qty":1,… │
╰────────────────── snippet ─╯╰─────────────────────────────────── row 1 of 64 · id bigint · 0 ms ─╯
  NORMAL  shop-local › public.orders  postgres@localhost:5432/shop · PostgreSQL 18.1
 i edit · o new · dd delete · Space select · / find · f filter · K whole value · [ ] tabs · ? help
```

<!-- End of the picture. -->

This is what `postuisql --demo` shows: sample data, no server needed.

## Install

On macOS and Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/Kittease/PostuiSQL/main/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/Kittease/PostuiSQL/main/install.ps1 | iex
```

With npm, on any of them:

```sh
npx @postuisql/cli --demo       # try it without installing it
npm install -g @postuisql/cli   # install the postuisql command
```

<details>
<summary>Requirements, updates and other versions</summary>

The executable needs macOS 14, a Linux with glibc 2.31 (not Alpine), or Windows on x64. Elsewhere, the npm package runs on Node 24.

The scripts install the latest release in `~/.local/bin`, or in `%LOCALAPPDATA%\Programs\PostuiSQL` on Windows, and say how to add that directory to your `PATH` when it is missing. Run them again to update.

Set `POSTUISQL_VERSION` to install another version, such as a pre-release, and `POSTUISQL_INSTALL_DIR` to install in another directory:

```sh
curl -fsSL https://raw.githubusercontent.com/Kittease/PostuiSQL/main/install.sh | POSTUISQL_VERSION=1.2.3-rc.1 sh
```

</details>

## First connection

Run `postuisql` and press <kbd>n</kbd> in the Profiles panel. Paste a `postgres://` URL to fill the form, or type the values. <kbd>Ctrl+t</kbd> tries the connection, and <kbd>Enter</kbd> saves the profile. Press <kbd>Enter</kbd> on it to connect, then <kbd>g2</kbd> to choose a table in the Schema panel.

The profile is saved in a file: `~/.postuisql/profiles.toml` for you alone, or the one of the `.postuisql/` directory of your repository, which you can share with your team. You can also write it yourself:

```toml
# .postuisql/profiles.toml
[profiles.shop]
host = "localhost"
database = "shop"
user = "ada"
```

Next time, open it by its name:

```sh
postuisql shop
postuisql postgres://ada@localhost/shop   # without a saved profile
```

PostuiSQL finds your password in the keychain of the system, in `PGPASSWORD` or in your pgpass file. If there is none, it asks for it and offers to save it in the keychain. A password is never written in a file.

The command line uses the same profiles:

```sh
postuisql schema list shop
postuisql query shop "SELECT id, status, total FROM orders" --limit 5
```

## Key ideas

**A table is a query.** Opening a table writes `SELECT * FROM public.orders;` in the SQL panel and shows its rows below. Filters and sorts change that SQL, so the statement on the screen is always the one that gave the rows.

**Changes wait in a queue.** The rows you add, edit and delete in the grid are marked there and listed in the Changes panel. Nothing is written until `:w` has shown you the SQL and you apply it, in one transaction. If someone else changed a row meanwhile, nothing is applied and you see which one. The SQL that you run yourself does not wait: it is committed at once, unless you start with `BEGIN`. A profile with `read_only = true` refuses every write.

**Snippets and reports are files.** A saved query is a `.sql` file, with its title, parameters and chart in comments. A report is a `.toml` file that lays out several queries as a dashboard. `:saveas <name>` saves the query on the screen, and the Queries & reports panel opens, creates and renames both. Commit them in `.postuisql/`, and your team has them too:

```sql
-- .postuisql/queries/sales/revenue.sql
-- @title Revenue by month
-- @param since date = 2026-01-01
-- @chart bar x=month y=revenue
SELECT month, revenue
FROM v_monthly_revenue
WHERE month >= to_char(:since::date, 'YYYY-MM')
ORDER BY month;
```

```sh
postuisql snippets run sales/revenue --profile shop --param since=2026-06-01
```

**Agents and scripts have their own way in.** Every command can print JSON or CSV, never asks a question, and ends with an exit code that tells what went wrong. `postuisql query` only reads, unless you add `--write`. Tell your agent to run this first:

```sh
postuisql agent-guide
```

## Keys

They follow vim, counts included: <kbd>j</kbd> goes down a row and <kbd>5j</kbd> goes down five. The bottom line shows the keys of the panel you are in, and <kbd>?</kbd> shows them all.

Everywhere:

| Keys | What it does |
| --- | --- |
| <kbd>Tab</kbd> | go to the next panel |
| <kbd>g1</kbd> | go to Profiles |
| <kbd>+</kbd> | zoom the panel, or put the others back |
| <kbd>:</kbd> | type a command |
| <kbd>Ctrl+c</kbd> | cancel what is running |
| <kbd>q</kbd> | quit |

In the rows:

| Keys | What it does |
| --- | --- |
| <kbd>i</kbd> | edit the value in its cell |
| <kbd>o</kbd> | add a row above the cursor |
| <kbd>dd</kbd> | delete the row, or the selected ones |
| <kbd>u</kbd> | undo the last step of the queue |
| <kbd>f</kbd> | keep the rows that have this value |
| <kbd>F</kbd> | open the filter builder |
| <kbd>s</kbd> | sort by the column: up, down, not at all |
| <kbd>gd</kbd> | go to the row that this value references |
| <kbd>gr</kbd> | list the rows that reference this one |
| <kbd>K</kbd> | show the whole value of the cell |

In the SQL:

| Keys | What it does |
| --- | --- |
| <kbd>Enter</kbd> | run the statement, or the selection |
| <kbd>i</kbd> | insert before the cursor |
| <kbd>=</kbd> | format lines of a motion (twice: statement) |
| <kbd>Ctrl+e</kbd> | open the text in $EDITOR |

[docs/keys.md](docs/keys.md) has all of them, with the commands typed after <kbd>:</kbd>. Every key can be changed.

## Known limits

- One connection is open at a time. `:db` goes to another database of the same server.
- Tables, columns and roles are created and changed in SQL: there is no form for them.
- PostuiSQL opens no SSH tunnel. Open it with `ssh -L`, and give its local port to the profile.
- The editor has the motions, operators, counts and visual modes of vim, but not its text objects, registers, macros or `.`.

## Documentation

- [Keys](docs/keys.md): every action, its keys and how to change them, and the commands typed after <kbd>:</kbd>
- [Configuration](docs/config.md): settings, themes and colours
- [Profiles, snippets and reports](docs/files.md): the files of `.postuisql/`
- [Command line](docs/cli.md): every command, for scripts and AI agents
- [Terminals](docs/terminals.md): what was checked in which one, missing keys, 16 colours and ASCII
- [Questions](docs/faq.md): passwords, production databases, terminals
- [Contributing](docs/CONTRIBUTING.md): run it from the source, tests and development database

PostuiSQL works with PostgreSQL 14 and later. It is under the [MIT licence](LICENSE).
