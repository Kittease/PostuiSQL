<p align="center">
  <img src="assets/logo/logo-animated.svg" width="160" height="160" alt="The PostuiSQL logo: an elephant whose eyes are a prompt and a blinking cursor">
</p>

# PostuiSQL

A PostgreSQL client for the terminal with vim-style keys: browse and edit your data, write SQL, and keep queries and reports as files beside your code. It opens [MySQL and MariaDB](#mysql-and-mariadb) and [SQLite files](#sqlite-files) too.

https://github.com/user-attachments/assets/b2379a4c-90ab-4dea-b229-d0deee2b0626

**Contents**

- [Install](#install)
- [Features](#features)
  - [Browse a database](#browse-a-database)
  - [Filter and sort](#filter-and-sort)
  - [Edit, then review the SQL](#edit-then-review-the-sql)
  - [Follow relations](#follow-relations)
  - [Write SQL with vim keys](#write-sql-with-vim-keys)
  - [Draw charts](#draw-charts)
  - [Share snippets and reports](#share-snippets-and-reports)
  - [Explain a query](#explain-a-query)
  - [Export and import](#export-and-import)
  - [Change the theme](#change-the-theme)
  - [Arrange the panels](#arrange-the-panels)
  - [Protect a database with a read-only profile](#protect-a-database-with-a-read-only-profile)
  - [Use it from scripts and AI agents](#use-it-from-scripts-and-ai-agents)
- [First connection](#first-connection)
- [MySQL and MariaDB](#mysql-and-mariadb)
- [SQLite files](#sqlite-files)
- [Keys](#keys)
- [Configuration](#configuration)
- [Documentation](#documentation)
- [Known limits](#known-limits)
- [Licence](#licence)
- [Acknowledgements](#acknowledgements)

## Install

Try it on sample data, without a server and without installing it:

```sh
npx @postuisql/cli --demo
```

Install the `postuisql` command with npm:

```sh
npm install -g @postuisql/cli
```

Or without npm, on macOS and Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/Kittease/PostuiSQL/main/install.sh | sh
```

And on Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/Kittease/PostuiSQL/main/install.ps1 | iex
```

The executables are also on the [release page](https://github.com/Kittease/PostuiSQL/releases/latest).

<details>
<summary>Requirements, updates and other versions</summary>

The executable needs macOS 14, a Linux with glibc 2.31 (not Alpine), or Windows on x64. Elsewhere, the npm package runs on Node 24.

The scripts install the latest release in `~/.local/bin`, or in `%LOCALAPPDATA%\Programs\PostuiSQL` on Windows, and say how to add that directory to your `PATH` when it is missing. Run them again to update.

Set `POSTUISQL_VERSION` to install another version, and `POSTUISQL_INSTALL_DIR` to install in another directory:

```sh
curl -fsSL https://raw.githubusercontent.com/Kittease/PostuiSQL/main/install.sh | POSTUISQL_VERSION=0.1.0 sh
```

</details>

## Features

- [Browse a database](#browse-a-database)
- [Filter and sort](#filter-and-sort)
- [Edit, then review the SQL](#edit-then-review-the-sql)
- [Follow relations](#follow-relations)
- [Write SQL with vim keys](#write-sql-with-vim-keys)
- [Draw charts](#draw-charts)
- [Share snippets and reports](#share-snippets-and-reports)
- [Explain a query](#explain-a-query)
- [Export and import](#export-and-import)
- [Change the theme](#change-the-theme)
- [Arrange the panels](#arrange-the-panels)
- [Protect a database with a read-only profile](#protect-a-database-with-a-read-only-profile)
- [Use it from scripts and AI agents](#use-it-from-scripts-and-ai-agents)

### Browse a database

Press <kbd>Enter</kbd> on a profile to connect, then <kbd>g2</kbd> to go to the schema, where <kbd>/</kbd> finds a table by its name and <kbd>Enter</kbd> opens it. Rows are read as you scroll, so a table of a million rows opens like a small one, and <kbd>G</kbd> goes to the real last row. <kbd>]</kbd> shows the next tab, such as the structure of the table, and <kbd>K</kbd> shows a long value in full. For the whole server, `:sizes` lists the largest tables, indexes or databases, `:roles` the roles, and `:grants` what each one was given: each command writes a query that you can read, filter and change. `:sessions` shows who is connected, what they run and who waits for whom, also while your own statement hangs.

https://github.com/user-attachments/assets/1de47c58-772b-4257-b106-1776fca38791

### Filter and sort

In the rows, <kbd>f</kbd> keeps those that have the value under the cursor, <kbd>s</kbd> sorts by its column, and <kbd>F</kbd> opens a builder, where <kbd>a</kbd> adds a condition on any column. Each of them rewrites the statement in the SQL panel, so the SQL on the screen is always what gave the rows. <kbd>X</kbd> clears the filters and the sort.

https://github.com/user-attachments/assets/30139234-803a-44a4-92f7-0d79e6bf93c9

### Edit, then review the SQL

Press <kbd>i</kbd> to edit a value in its cell, with suggestions for enums and foreign keys, <kbd>dd</kbd> to delete a row and <kbd>o</kbd> to add one. Changes are marked in the rows and wait in the Changes panel, where <kbd>u</kbd> takes back the last one. Nothing is written until <kbd>a</kbd> there, or `:w` anywhere, has shown you the exact SQL and you press <kbd>Enter</kbd> to apply it in one transaction. If someone else changed a row meanwhile, nothing is applied and you see which one.

https://github.com/user-attachments/assets/3ceaa1ac-bd62-495b-ac67-24d7eb92a8a9

### Follow relations

On a foreign key, <kbd>gd</kbd> goes to the row that the value references, and <kbd>Ctrl+o</kbd> comes back to the same cell. <kbd>gr</kbd> lists the tables that reference the row, with the number of rows in each. The Relations tab draws the table with those around it: move between them with <kbd>h</kbd> <kbd>j</kbd> <kbd>k</kbd> <kbd>l</kbd>, and press <kbd>Enter</kbd> to put another one in the centre.

https://github.com/user-attachments/assets/2927ce0b-562a-4a1f-9aaf-89db6b1a14c8

### Write SQL with vim keys

The SQL panel has the motions, operators, text objects, counts and visual modes of vim, with relative line numbers. <kbd>c</kbd> <kbd>i(</kbd> changes what is in the parentheses, and <kbd>d</kbd> <kbd>as</kbd> removes a statement. <kbd>.</kbd> repeats the last change. <kbd>"</kbd> <kbd>a</kbd> before a command names one of the registers, which `:registers` lists. <kbd>q</kbd> <kbd>a</kbd> records a macro until <kbd>q</kbd>, and <kbd>@</kbd> <kbd>a</kbd> plays it: in the editor, `:q` quits. <kbd>m</kbd> <kbd>a</kbd> marks a place, and <kbd>'</kbd> <kbd>a</kbd> goes back to its line: a capital letter does so from any buffer, and `:marks` lists them. It suggests the tables and columns of your database as you type, and <kbd>Tab</kbd> accepts a suggestion. <kbd>gg</kbd> then <kbd>=</kbd> <kbd>G</kbd> formats the whole text, <kbd>Enter</kbd> runs the statement under the cursor, and <kbd>Ctrl+e</kbd> opens the text in your own editor.

https://github.com/user-attachments/assets/bfee85c1-b343-43bf-b153-bd881e81169a

### Draw charts

The Chart tab draws the rows of a query as bars, stacked bars, lines, areas or one large number. Press <kbd>c</kbd> there to choose the type and the columns. The choice is a comment at the top of the SQL, so it is saved with the query, and a saved query that has a chart opens on it when you press <kbd>Enter</kbd> in the Queries & reports panel.

https://github.com/user-attachments/assets/658fba5c-6a65-48a5-bcae-f5e373b2f7df

### Share snippets and reports

`:saveas <name>` saves the query on the screen as a snippet, a `.sql` file with its title, parameters and chart in comments. A report is a `.toml` file that lays out several queries as a dashboard: <kbd>h</kbd> <kbd>j</kbd> <kbd>k</kbd> <kbd>l</kbd> move between its blocks, <kbd>z</kbd> shows one of them in full screen, where <kbd>n</kbd> and <kbd>p</kbd> go to the others, and <kbd>r</kbd> runs its queries again. Both are listed in the Queries & reports panel, where <kbd>Enter</kbd> opens them. Commit them in the `.postuisql/` directory of your repository, and your team has them too.

https://github.com/user-attachments/assets/32586f2b-7893-4a45-8974-52948b9e98b2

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

### Explain a query

`:explain` shows the plan of the statement under the cursor as a tree, with a bar for each step: its own cost, then the cost of the steps below it. `:explain analyze` runs the statement to measure the time instead, then undoes what it did. The slowest step is marked, and so are those where the planner was wrong about the number of rows.

https://github.com/user-attachments/assets/e45790a1-1e92-4fc7-92fc-bea5ecbf3423

### Export and import

`:export csv` saves the selected rows, or every row of the query when none is selected. It also writes `json` and `sql`, and `:copy csv` puts rows in the clipboard instead. `:import <path>` adds the rows of a CSV file to the open table: it shows you the first ones, then adds all of them in one transaction, or none.

https://github.com/user-attachments/assets/43fa63db-134e-462c-93d8-87a6745aebc5

### Change the theme

`:theme` lists the fifteen built-in themes, among them One Dark, Catppuccin, Gruvbox, Nord and Tokyo Night, and one that uses the colours of your terminal. The whole interface changes as you move with <kbd>j</kbd> and <kbd>k</kbd>. <kbd>Enter</kbd> keeps the theme until you quit, and <kbd>Esc</kbd> goes back to the one before. To keep it for good, write its name in [the configuration](docs/config.md), where you can also change each colour.

https://github.com/user-attachments/assets/2adaefd5-cd90-4c40-a67a-f314e75c6102

### Arrange the panels

Put each panel where you want it. A layout is one line, with the numbers that the panels have in their border: `:layout 5 | 6` puts the query on the left and its results on the right, and `:layout reset` goes back. Keys change it too. <kbd>Ctrl+w H</kbd>, <kbd>Ctrl+w J</kbd>, <kbd>Ctrl+w K</kbd> and <kbd>Ctrl+w L</kbd> move the panel you are in to a side of the screen, <kbd>Ctrl+w &gt;</kbd> makes it wider, <kbd>Ctrl+w c</kbd> hides it, and <kbd>g1</kbd> to <kbd>g6</kbd> show it again. PostuiSQL remembers your layout, and `config.toml` can give names to several, for you or for your team. <kbd>+</kbd> alone shows one panel in full screen. [Layout](docs/layout.md) explains all of it, with drawings.

https://github.com/user-attachments/assets/e6641477-8628-4db4-8ea2-a6f43cdf1520

### Protect a database with a read-only profile

A profile with `read_only = true` refuses every write. Editing keys such as <kbd>i</kbd> say that the profile is read-only instead of opening the cell. An `UPDATE` that you type and run is refused by the server itself, because every statement runs in a read-only transaction.

https://github.com/user-attachments/assets/cbb5e91a-ee03-4665-8c20-ed91431e2529

### Use it from scripts and AI agents

The same program has a command line that uses the same profiles. Every command prints a table to read, or JSON and CSV to pipe into `jq` and other tools, never asks a question, and ends with an exit code that tells what went wrong. A value found by one query goes into the next one with `--param`, and the count and the time are left out of a pipe. `postuisql query` only reads, unless you add `--write`. Tell your agent to run `postuisql agent-guide` first: it prints the commands, the output and the safety rules.

https://github.com/user-attachments/assets/5aff2fc7-f0c0-4a50-ae47-7c27cd066830

```sh
postuisql schema list shop
postuisql query shop "SELECT id, status, total FROM orders" --limit 5 --format json
postuisql snippets run sales/revenue --profile shop --param since=2026-06-01
```

## First connection

Run `postuisql` and press <kbd>n</kbd> in the Profiles panel. Paste a `postgres://` URL to fill the form, or type the values. <kbd>Ctrl+t</kbd> tries the connection, <kbd>Enter</kbd> saves the profile, and <kbd>Enter</kbd> on the profile connects.

The form asks where to save it: in `~/.postuisql/` for you alone, or in the `.postuisql/` directory of your repository, to share it with your team. It is a plain file, which you can also write yourself:

```toml
# .postuisql/profiles.toml
[profiles.shop]
host = "localhost"
database = "shop"
user = "ada"
```

A password is never written in these files. PostuiSQL finds it in the keychain of your system, in `PGPASSWORD` or in your pgpass file. If there is none, it asks for it and offers to save it in the keychain.

Next time, open the profile by its name, or give a URL without saving anything:

```sh
postuisql shop
postuisql postgres://ada@localhost/shop
```

Without either, `postuisql` also offers the database of `DATABASE_URL`, from the environment or a `.env` file, as [the last row of the Profiles panel](docs/faq.md#does-it-read-database_url-and-env).

## MySQL and MariaDB

Give a URL to connect to MySQL 5.7, MariaDB 10.2, or a later version:

```sh
postuisql mysql://ada@localhost/shop
postuisql mariadb://ada@localhost/shop
```

To keep it as a profile, press <kbd>N</kbd> in the Profiles panel, or write its `engine` in [the file of the profiles](docs/files.md#mysql-and-mariadb-profiles). The password comes from the keychain or from `MYSQL_PWD`, or is asked for.

The features above work there too. Each database of the server is a schema of the Schema panel, so one connection shows them all. Before you rely on them, read what these servers do not promise:

- [A read-only profile](docs/files.md#read-only-profiles) protects your tables, but not always the server itself. Use an account that can only read.
- [A table that is not transactional](docs/faq.md#which-mysql-and-mariadb-tables-cannot-undo-a-change), such as one of MyISAM, keeps what was written before a failure.
- [Some logins send the password itself](docs/faq.md#mysql-asks-for-the-password-itself-what-does-it-mean). PostuiSQL only does it for a server that proves who it is, or when you allow it.

The rest is in [Known limits](#known-limits).

## SQLite files

Give the path of a file to open it, without a server, a user or a password:

```sh
postuisql notes.db
```

To keep it as a profile, press <kbd>N</kbd> in the Profiles panel, or write its `engine` and its `path` in [the file of the profiles](docs/files.md#sqlite-profiles). The command line then takes it by its name, as any other profile.

The features above work on a SQLite file as they do on PostgreSQL: rows read as you scroll, filters, edits with their review, relations, completion, charts, snippets, reports, export, import and read-only profiles. What does not is in [Known limits](#known-limits).

## Keys

They follow vim, counts included: <kbd>5j</kbd> goes down five rows. The bottom line shows the main keys of the panel you are in, and <kbd>?</kbd> shows them all, where <kbd>/</kbd> searches them. These work everywhere:

| Keys | What it does |
| --- | --- |
| <kbd>Tab</kbd> | go to the next panel |
| <kbd>g1</kbd> | go to Profiles |
| <kbd>]</kbd> | show the next tab of the results |
| <kbd>gt</kbd> | go to the next buffer, or to a number |
| <kbd>+</kbd> | zoom the panel, or put the others back |
| <kbd>Ctrl+w +</kbd> | make the panel taller, or else wider |
| <kbd>Ctrl+w &gt;</kbd> | make the panel wider |
| <kbd>Ctrl+w =</kbd> | make the size of every panel automatic |
| <kbd>Ctrl+w L</kbd> | put the panel far right, or right of panel N |
| <kbd>Ctrl+w x</kbd> | exchange the panel with the next, or panel N |
| <kbd>Ctrl+w c</kbd> | hide the panel, until you go to it |
| <kbd>Ctrl+w s</kbd> | hide panels 1 to 4, or show them again |
| <kbd>Ctrl+w Space</kbd> | go to the next layout of config.toml |
| <kbd>:</kbd> | type a command |
| <kbd>Ctrl+c</kbd> | cancel what is running |
| <kbd>q</kbd> | quit |

N is a number that you type before the last key: `Ctrl+w 2 L` puts the panel on the right of panel 2.

[docs/keys.md](docs/keys.md) has the others, and the commands typed after <kbd>:</kbd>.

## Configuration

Settings, colours, keys and layouts are in `config.toml`, in `~/.postuisql/` for you or in the `.postuisql/` directory of a repository for everyone who works on it. Every key can be changed. See [the settings](docs/config.md), [the layouts](docs/layout.md#give-names-to-layouts) and [how to change the keys](docs/keys.md#change-the-keys).

## Documentation

- [Keys](docs/keys.md): every action and command, and how to change the keys
- [Configuration](docs/config.md): settings, themes and colours
- [Layout](docs/layout.md): where the panels are, how large, and how to change it, with drawings
- [Profiles, snippets and reports](docs/files.md): the files of `.postuisql/`
- [Command line](docs/cli.md): every command, for scripts and AI agents
- [Terminals](docs/terminals.md): what was checked in which one, missing keys, 16 colours and ASCII
- [Questions](docs/faq.md): passwords, production databases, terminals
- [Contributing](docs/CONTRIBUTING.md): run it from the source, tests and development database

## Known limits

- PostuiSQL only works with PostgreSQL 14 and later, MySQL 5.7 and later, MariaDB 10.2 and later, and SQLite files.
- The executables are not signed, so macOS or Windows can [warn about them](docs/faq.md#macos-or-windows-warns-about-the-executable).
- At most nine connections are open at the same time, and a profile is open once. Duplicate it to open two of its databases.
- Tables, columns and roles are created and changed in SQL: there is no form for them.
- `:sessions` only shows the sessions. Cancel or end one in SQL, with `pg_cancel_backend` or `pg_terminate_backend`, or with `KILL` on MySQL and MariaDB.
- `:grants` lists what was given, and not what follows from it: a superuser, the owner of a table or the member of a role can do more. With PostgreSQL, it leaves out the privileges on functions and on types.
- A profile that goes through an [SSH server](docs/files.md#profiles) cannot answer what `ssh` asks, such as a passphrase or a new host key: add your key to the agent with `ssh-add`, and run `ssh` once in a terminal.
- Several panels cannot share one place as tabs, and the mouse does not move or resize them: [the keys](docs/layout.md#the-keys) do.
- A macro of the editor only has the keys of the editor: it cannot run a statement or go to another panel.

With MySQL and MariaDB:

- The tests run on MySQL 8.4 and 9, and on MariaDB 10.11 and 11. Older versions are accepted, but were not tried.
- A [read-only profile](docs/files.md#read-only-profiles) cannot stop a procedure that changes the settings or the files of the server, when the account has the right to.
- Changes, and an import, are not all or nothing in [tables that are not transactional](docs/faq.md#which-mysql-and-mariadb-tables-cannot-undo-a-change), such as those of MyISAM.
- `:sizes` gives the sizes that the server estimates. `:sizes indexes` only has those of InnoDB, and needs the right to read `mysql.innodb_index_stats`.
- In `:roles` and `:grants`, an account that cannot read the `mysql` database only sees its own rights.
- `:sessions` has neither the last statement of a session that runs nothing, nor when it connected. An account without `PROCESS` only sees its own sessions.
- There is no `RETURNING` in MySQL. MariaDB has it for `INSERT` and `DELETE`, not for `UPDATE`.
- `:explain analyze` only measures what reads, and nothing is explained by MySQL before 8.0.21. A read-only profile does not explain a write.
- `:db` is refused: the databases of the server are all in the Schema panel.
- Filters have no `ILIKE`. Whether `LIKE` ignores the case depends on the collation of the column.
- An error says what is wrong, without the place in the statement.
- Three values change when you edit them or paste them elsewhere, without a message: a character of an old encoding that Unicode does not have becomes `?`, a date inside a JSON of MySQL becomes a text, and a `TIMESTAMP` in the hour that comes twice at the end of summer time becomes the first of the two.
- A trigger or a procedure whose body has several statements needs `BEGIN ... END`, or a `DELIMITER` line before it.
- An account that cannot see the triggers or the checks of a table does not see them here either. MariaDB then shows its JSON columns as `longtext`.
- A query that the server has to sort is sorted again as you scroll, which takes about a second for a million rows.
- The Schema panel has no number of rows for a table that the server counts as empty, which it can do just after it was filled.
- `~/.my.cnf` is not read.

With a SQLite file:

- `:explain` shows the steps of a statement, without a cost. `:explain analyze` is refused: SQLite does not tell how long a step takes.
- PostuiSQL opens a file that exists, and never creates one. An encrypted file cannot be opened.
- `:roles` and `:grants` are refused: SQLite has no roles. So is `:sessions`: SQLite does not know which programs have the file open.
- A file is one database, so `:db` is refused. Open another profile, or run `ATTACH`, which a read-only profile refuses.
- [Cancelling a statement](docs/faq.md#what-do-i-lose-when-i-cancel-a-statement-on-a-sqlite-file) opens the file again: an open transaction, temporary tables, attached files and `PRAGMA` settings are lost.
- While another program writes to the file, a write waits for 5 seconds, then fails.
- Extensions cannot be loaded, and functions that SQLite leaves to them, such as `REGEXP`, are missing.
- The Schema panel has the number of rows of a table only after `ANALYZE` ran on the file.
- Dates are not checked when you edit or import them, because SQLite has no type for them.
- The npm package opens a read-only profile on Node 24.15 and later only. The executable has no such limit.

## Licence

PostuiSQL is under the [MIT licence](LICENSE).

## Acknowledgements

- [LazyGit](https://github.com/jesseduffield/lazygit), for being the inspiration behind this project and one of the best pieces of TUI software out there.
- [LazySQL](https://github.com/jorgerojas26/lazysql), for leading the way, even though it didn't click for me.
- [rainfrog](https://github.com/achristmascarl/rainfrog), for creating a beautiful, minimalist and modern TUI client.
- [Supabase](https://github.com/supabase/supabase), for providing the best UI and UX I've used so far in a database client.
- [Vercel's TUI SDK](https://github.com/vercel-labs/tui), for making it possible to build this project.
