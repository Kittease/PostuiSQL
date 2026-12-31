<p align="center">
  <img src="assets/logo/logo-animated.svg" width="160" height="160" alt="The PostuiSQL logo: an elephant whose eyes are a prompt and a blinking cursor">
</p>

# PostuiSQL

A PostgreSQL client for the terminal with vim-style keys: browse and edit your data, write SQL, and keep queries and reports as files beside your code.

https://github.com/user-attachments/assets/b2379a4c-90ab-4dea-b229-d0deee2b0626

Thousands of orders scroll by, two of them are edited in place, and the SQL of the changes is reviewed and applied. Then come the structure of the table, a chart of the same orders and the themes.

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

Press <kbd>Enter</kbd> on a profile to connect, then <kbd>g2</kbd> to go to the schema, where <kbd>/</kbd> finds a table by its name and <kbd>Enter</kbd> opens it. Rows are read as you scroll, so a table of a million rows opens like a small one, and <kbd>G</kbd> goes to the real last row. <kbd>]</kbd> shows the next tab, such as the structure of the table, and <kbd>K</kbd> shows a long value in full. The video connects to a profile, finds the events table, scrolls through its rows and jumps to the last one, number 1,000,000.

https://github.com/user-attachments/assets/1de47c58-772b-4257-b106-1776fca38791

### Filter and sort

In the rows, <kbd>f</kbd> keeps those that have the value under the cursor, <kbd>s</kbd> sorts by its column, and <kbd>F</kbd> opens a builder, where <kbd>a</kbd> adds a condition on any column. Each of them rewrites the statement in the SQL panel, so the SQL on the screen is always what gave the rows. <kbd>X</kbd> clears the filters and the sort. The video keeps the shipped orders, sorts them by total and adds a condition on the currency, while the SQL gets its `WHERE` and its `ORDER BY`.

https://github.com/user-attachments/assets/30139234-803a-44a4-92f7-0d79e6bf93c9

### Edit, then review the SQL

Press <kbd>i</kbd> to edit a value in its cell, with suggestions for enums and foreign keys, <kbd>dd</kbd> to delete a row and <kbd>o</kbd> to add one. Changes are marked in the rows and wait in the Changes panel, where <kbd>u</kbd> takes back the last one. Nothing is written until <kbd>a</kbd> there, or `:w` anywhere, has shown you the exact SQL and you press <kbd>Enter</kbd> to apply it in one transaction. If someone else changed a row meanwhile, nothing is applied and you see which one. The video changes the status of an order, deletes another one, then reviews the `UPDATE` and the `DELETE` and applies them.

https://github.com/user-attachments/assets/3ceaa1ac-bd62-495b-ac67-24d7eb92a8a9

### Follow relations

On a foreign key, <kbd>gd</kbd> goes to the row that the value references, and <kbd>Ctrl+o</kbd> comes back to the same cell. <kbd>gr</kbd> lists the tables that reference the row, with the number of rows in each. The Relations tab draws the table with those around it: move between them with <kbd>h</kbd> <kbd>j</kbd> <kbd>k</kbd> <kbd>l</kbd>, and press <kbd>Enter</kbd> to put another one in the centre. The video goes from an order to its customer and back, lists the rows that reference the order, then shows the diagram of the table.

https://github.com/user-attachments/assets/2927ce0b-562a-4a1f-9aaf-89db6b1a14c8

### Write SQL with vim keys

The SQL panel has the motions, operators, counts and visual modes of vim, with relative line numbers. It suggests the tables and columns of your database as you type, and <kbd>Tab</kbd> accepts a suggestion. <kbd>gg</kbd> then <kbd>=</kbd> <kbd>G</kbd> formats the whole text, <kbd>Enter</kbd> runs the statement under the cursor, and <kbd>Ctrl+e</kbd> opens the text in your own editor. The video types a query in lower case, takes the orders table from the suggestions, formats the text and runs it.

https://github.com/user-attachments/assets/bfee85c1-b343-43bf-b153-bd881e81169a

### Draw charts

The Chart tab draws the rows of a query as bars, stacked bars, lines, areas or one large number. Press <kbd>c</kbd> there to choose the type and the columns. The choice is a comment at the top of the SQL, so it is saved with the query, and a saved query that has a chart opens on it when you press <kbd>Enter</kbd> in the Queries & reports panel. The video opens two saved queries: the revenue since January as an area, then the ten best sellers as bars.

https://github.com/user-attachments/assets/658fba5c-6a65-48a5-bcae-f5e373b2f7df

### Share snippets and reports

`:saveas <name>` saves the query on the screen as a snippet, a `.sql` file with its title, parameters and chart in comments. A report is a `.toml` file that lays out several queries as a dashboard: <kbd>h</kbd> <kbd>j</kbd> <kbd>k</kbd> <kbd>l</kbd> move between its blocks, <kbd>z</kbd> shows one of them in full screen, where <kbd>n</kbd> and <kbd>p</kbd> go to the others, and <kbd>r</kbd> runs its queries again. Both are listed in the Queries & reports panel, where <kbd>Enter</kbd> opens them. Commit them in the `.postuisql/` directory of your repository, and your team has them too. The video opens a sales report of five blocks, shows its two charts in full screen, one after the other, and comes back.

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

`:explain` shows the plan of the statement under the cursor as a tree, with a bar for each step: its own cost, then the cost of the steps below it. `:explain analyze` runs the statement to measure the time instead, then undoes what it did. The slowest step is marked, and so are those where the planner was wrong about the number of rows. The video measures a query, then moves down the tree of its plan, where a legend explains the bars and the slowest step is in red.

https://github.com/user-attachments/assets/e45790a1-1e92-4fc7-92fc-bea5ecbf3423

### Export and import

`:export csv` saves the selected rows, or every row of the query when none is selected. It also writes `json` and `sql`, and `:copy csv` puts rows in the clipboard instead. `:import <path>` adds the rows of a CSV file to the open table: it shows you the first ones, then adds all of them in one transaction, or none. The video exports the customers table to a CSV file.

https://github.com/user-attachments/assets/43fa63db-134e-462c-93d8-87a6745aebc5

### Change the theme

`:theme` lists the fifteen built-in themes, among them One Dark, Catppuccin, Gruvbox, Nord and Tokyo Night, and one that uses the colours of your terminal. The whole interface changes as you move with <kbd>j</kbd> and <kbd>k</kbd>. <kbd>Enter</kbd> keeps the theme until you quit, and <kbd>Esc</kbd> goes back to the one before. To keep it for good, write its name in [the configuration](docs/config.md), where you can also change each colour. The video goes down the list, then comes back to One Dark Deep.

https://github.com/user-attachments/assets/2adaefd5-cd90-4c40-a67a-f314e75c6102

### Arrange the panels

<kbd>Ctrl+w +</kbd> and <kbd>Ctrl+w -</kbd> make the panel you are in larger or smaller, <kbd>Ctrl+w &gt;</kbd> and <kbd>Ctrl+w &lt;</kbd> make it wider or narrower, and <kbd>Ctrl+w =</kbd> resets the sizes. They take a count, as in vim. <kbd>+</kbd> alone shows the SQL, the results or any other panel in full screen, and pressed again it puts the others back. The keys and the settings are yours to change too, in [`config.toml`](docs/config.md). The video makes the sidebar wider, then the results and the SQL taller, and shows each of these two in full screen.

https://github.com/user-attachments/assets/56aa55ea-ffcb-4698-8050-7b277857ff40

### Protect a database with a read-only profile

A profile with `read_only = true` refuses every write. Editing keys such as <kbd>i</kbd> say that the profile is read-only instead of opening the cell. An `UPDATE` that you type and run is refused by the server itself, because every statement runs in a read-only transaction. The video tries both, and both are refused.

https://github.com/user-attachments/assets/cbb5e91a-ee03-4665-8c20-ed91431e2529

### Use it from scripts and AI agents

The same program has a command line that uses the same profiles. Every command prints a table to read, or JSON and CSV to pipe into `jq` and other tools, never asks a question, and ends with an exit code that tells what went wrong. A value found by one query goes into the next one with `--param`, and the count and the time are left out of a pipe. `postuisql query` only reads, unless you add `--write`. Tell your agent to run `postuisql agent-guide` first: it prints the commands, the output and the safety rules. The video prints three products as a table, then as JSON from which `jq` takes the names, lines up the CSV of a snippet with `column`, and ends with a `DELETE` that is refused.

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

## Keys

They follow vim, counts included: <kbd>5j</kbd> goes down five rows. The bottom line shows the main keys of the panel you are in, and <kbd>?</kbd> shows them all, where <kbd>/</kbd> searches them. These work everywhere:

| Keys | What it does |
| --- | --- |
| <kbd>Tab</kbd> | go to the next panel |
| <kbd>g1</kbd> | go to Profiles |
| <kbd>]</kbd> | show the next tab of the results |
| <kbd>gt</kbd> | go to the next buffer, or to a number |
| <kbd>+</kbd> | zoom the panel, or put the others back |
| <kbd>Ctrl+w +</kbd> | make the panel larger |
| <kbd>:</kbd> | type a command |
| <kbd>Ctrl+c</kbd> | cancel what is running |
| <kbd>q</kbd> | quit |

[docs/keys.md](docs/keys.md) has the others, and the commands typed after <kbd>:</kbd>.

## Configuration

Settings, colours and keys are in `config.toml`, in `~/.postuisql/` for you or in the `.postuisql/` directory of a repository for everyone who works on it. Every key can be changed. See [the settings](docs/config.md) and [how to change the keys](docs/keys.md#change-the-keys).

## Documentation

- [Keys](docs/keys.md): every action and command, and how to change the keys
- [Configuration](docs/config.md): settings, themes and colours
- [Profiles, snippets and reports](docs/files.md): the files of `.postuisql/`
- [Command line](docs/cli.md): every command, for scripts and AI agents
- [Terminals](docs/terminals.md): what was checked in which one, missing keys, 16 colours and ASCII
- [Questions](docs/faq.md): passwords, production databases, terminals
- [Contributing](docs/CONTRIBUTING.md): run it from the source, tests and development database

## Known limits

- PostuiSQL only works with PostgreSQL, version 14 and later.
- The executables are not signed, so macOS or Windows can [warn about them](docs/faq.md#macos-or-windows-warns-about-the-executable).
- One connection is open at a time. `:db` goes to another database of the same server.
- Tables, columns and roles are created and changed in SQL: there is no form for them.
- There is no SSH tunnel. Open one with `ssh -L`, and give its local port to the profile.
- The editor does not have the text objects, registers, macros and `.` of vim.

## Licence

PostuiSQL is under the [MIT licence](LICENSE).

## Acknowledgements

- [LazyGit](https://github.com/jesseduffield/lazygit), for being the inspiration behind this project and one of the best pieces of TUI software out there.
- [LazySQL](https://github.com/jorgerojas26/lazysql), for leading the way, even though it didn't click for me.
- [rainfrog](https://github.com/achristmascarl/rainfrog), for creating a beautiful, minimalist and modern TUI client.
- [Supabase](https://github.com/supabase/supabase), for providing the best UI and UX I've used so far in a database client.
- [Vercel's TUI SDK](https://github.com/vercel-labs/tui), for making it possible to build this project.
