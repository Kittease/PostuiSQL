# Profiles, snippets and reports

PostuiSQL keeps what you save in plain files, in two directories with the same layout:

```
.postuisql/
  profiles.toml        connections, without passwords
  config.toml          settings, colours, keys and layouts
  queries/**/*.sql     snippets: saved queries
  reports/*.toml       reports: saved dashboards
```

- `~/.postuisql/` (`%USERPROFILE%\.postuisql` on Windows) is yours: the `user` scope.
- The nearest `.postuisql/` from the working directory up belongs to the repository: the `repo` scope. Commit it to share it with your team.

When both have a profile, a snippet, a report or a layout of the same name, the one of the repository is used. Settings are described in [config.md](config.md), and keys in [keys.md](keys.md).

The statements you run in the interface are kept in `~/.postuisql/state/history/`, in one file for each profile that only you can read, and never in the repository. `:history` finds them again. There, <kbd>Ctrl+y</kbd> copies a statement, <kbd>Ctrl+x</kbd> deletes it and <kbd>Ctrl+l</kbd> the whole history of the profile. A statement that names a password, such as `ALTER ROLE ada PASSWORD '...'`, is not kept, but one that holds a password without naming it is. `state/session.json` remembers the last profile and the last table, to open them again. `state/panels.json` remembers the [layout of the panels](#layouts).

A mistake in a file never stops PostuiSQL. The line, the block or the profile concerned is left out, and a message says why.

## Profiles

```toml
# .postuisql/profiles.toml
[profiles.shop]
host = "localhost"
port = 5432
database = "shop"
user = "ada"

[profiles.shop-prod]
host = "db.example.com"
database = "shop"
user = "ada"
sslmode = "verify-full"
sslrootcert = "system"
read_only = true

[profiles.shop-mysql]
engine = "mysql"
host = "localhost"
database = "shop"
user = "ada"

[profiles.notes]
engine = "sqlite"
path = "../data/notes.db"
```

| Key | Default | What it is |
| --- | --- | --- |
| `host` | required | A host name, an IP address, or the directory of a Unix socket |
| `port` | `5432` | The port |
| `database` | required | The database |
| `user` | required | The role that logs in |
| `sslmode` | `"prefer"` | `disable`, `prefer`, `require`, `verify-ca` or `verify-full`, with the meaning they have in `psql` |
| `sslrootcert` | not set | The certificate authorities to trust: `"system"`, or a path that starts from the `.postuisql/` directory. `"system"` needs `verify-full`, which is then the default |
| `channel_binding` | `"prefer"` | `prefer`, `require` or `disable`: whether the login is [bound to the certificate of the server](faq.md#what-does-channel_binding-protect). Without it, the `PGCHANNELBINDING` variable chooses |
| `ssh` | not set | The SSH server that leads to the host: a `Host` of `~/.ssh/config`, or `[user@]host[:port]`. `host` and `port` are then those that this server sees, so `localhost` is the SSH server itself. PostuiSQL runs the `ssh` program of your system, which [cannot ask anything yet](../README.md#known-limits) |
| `read_only` | `false` | Whether every write is refused |

In the interface, the Profiles panel lists the profiles of both places:

| Keys | What they do |
| --- | --- |
| `Enter` | Connect |
| `x` | Disconnect |
| `n` | Create a profile, with a form that a pasted `postgres://` URL fills |
| `N` | Create a profile for MySQL, MariaDB or a SQLite file |
| `e` | Edit it |
| `y` | Create another one from it |
| `dd` | Delete it, after a question |

In the form, `Ctrl+t` tries the connection. `sslrootcert` has no field: write it in the file, or paste a URL that has it. `channel_binding` is "SSL binding" there, and `postuisql profiles show` does not print it. `ssh` has no field either: write it in the file, and the form keeps it.

A name cannot contain a slash. A profile with an unknown key is refused as a whole, so that a typo in `read_only` does not open a connection that can write.

### MySQL and MariaDB profiles

They have the keys above except `channel_binding`, and these:

| Key | Default | What it is |
| --- | --- | --- |
| `engine` | required | `"mysql"` or `"mariadb"`. A profile without `engine` is for PostgreSQL |
| `port` | `3306` | The port |
| `host` | required | As above. For a Unix socket, it is the whole path of the socket, such as `"/tmp/mysql.sock"`. `localhost` is always reached by the network |
| `database` | required | The database where names without one are looked for. The others that the account can see are listed too |
| `allow_cleartext_password` | `false` | Whether [the password itself](faq.md#mysql-asks-for-the-password-itself-what-does-it-mean) can be sent to a server that does not prove who it is |

`engine` must be the one of the server, because the two do not read SQL in the same way. With the other one, the connection is refused before anything is sent, and the message says what to write.

A URL starts with `mysql://` or `mariadb://`, and names a database. Its options are `sslmode`, `sslrootcert`, `connect_timeout`, `socket` and `allow_cleartext_password`. `ssl-mode` and `ssl-ca` are read too, with the values that the `mysql` program gives them. The options that other programs add, such as `charset`, are ignored with a warning, and any other is refused.

`postuisql profiles show` does not print `allow_cleartext_password`.

### SQLite profiles

The profile of a SQLite file has these keys, and none of the others:

| Key | Default | What it is |
| --- | --- | --- |
| `engine` | required | `"sqlite"`. A profile without `engine` is for PostgreSQL |
| `path` | required | The file, which must exist. A path that is not whole starts from the `.postuisql/` directory, and `~` is your home directory |
| `read_only` | `false` | Whether every write is refused |

Here `../data/notes.db` is in the repository, beside `.postuisql/`, so the profile works for everyone who has the file there. In the form, a path that you type starts from the directory where you opened PostuiSQL instead. In a profile of the repository, it is saved from `.postuisql/` when the file is inside the repository, and whole otherwise.

There is no password, so none is asked for or looked for. There is no `ssh` either, because the file is opened on this machine: run PostuiSQL on the server that has the file, or copy it.

### Passwords

A password is never in these files, and a profile that has one is refused. PostuiSQL looks for it in this order:

1. The keychain of the system: Keychain on macOS, Credential Manager on Windows, and the Secret Service on Linux, which needs the `secret-tool` command.
2. The `PGPASSWORD` variable.
3. The pgpass file: `~/.pgpass`, `%APPDATA%\postgresql\pgpass.conf` on Windows, or the one that `PGPASSFILE` names. For a profile with `ssh`, a line for `localhost` or `127.0.0.1` is not used, because it has the password of a server of this machine.

For MySQL and MariaDB, it looks in the keychain, then in the `MYSQL_PWD` variable. `PGPASSWORD` and the pgpass file are never used for them, and neither is `~/.my.cnf`.

If there is none, or if the server refuses it, the interface asks for the password, then offers to save it in the keychain. Commands never ask: they end with exit code 3.

### Read-only profiles

With `read_only = true`, every statement runs in a read-only transaction, so the server itself refuses to write. Statements that would lift this protection are refused before they are sent, and so is `COPY ... TO` a file or a program of the server.

It does not replace the privileges of the role. PostgreSQL does not count everything as a write: functions such as `pg_terminate_backend` still work for a role that may call them.

MySQL and MariaDB have a weaker protection of their own, which a typed `SET` can lift. PostuiSQL runs each statement in a transaction that only it can end, and refuses what such a transaction does not cover: `SET GLOBAL`, `INTO OUTFILE`, `PREPARE`, and the commands that stop the server or change its replication. Your tables are then safe from what you type. Two things are not covered, because PostuiSQL cannot read what is inside a procedure or a function:

- When the account has the right to, a procedure that you call can still change the settings of the server (`SET GLOBAL`), write a file on its disk (`INTO OUTFILE`), change its replication, or stop it.
- When a MariaDB server records its statements in `performance_schema`, which it does not do by default, a procedure written to get around the protection can write in your tables. PostuiSQL says so afterwards, and closes the session.

An account that can only read has neither of these limits: use one for a database that matters. A server or a proxy that does not know `XA` transactions cannot open a read-only profile, and the message says so.

A SQLite file is opened to read only, so SQLite itself refuses to write, and `ATTACH` and `VACUUM` are refused because they can write other files. When the file is in WAL mode, SQLite can create two files beside it, which end with `-wal` and `-shm`, even to read. It changes nothing in the file. With the npm package, a read-only SQLite profile needs Node 24.15 or later, or 25.8 or later for Node 25: on an older one the connection is refused, and the message says what to install.

## Snippets

A snippet is a `.sql` file in `queries/`. Its name is its path without `.sql`, here `sales/revenue`:

```sql
-- .postuisql/queries/sales/revenue.sql
-- @title Revenue by month
-- @description Orders and revenue of each month
-- @param since date = 2026-01-01
-- @chart bar x=month y=revenue
SELECT month, orders, revenue
FROM v_monthly_revenue
WHERE month >= to_char(:since::date, 'YYYY-MM')
ORDER BY month;
```

The lines that start with `-- @` come before the statement, and are all optional:

- `-- @title <text>` and `-- @description <text>` say what it is.
- `-- @param <name> [type] [= default]` describes a parameter, one line for each. The default is written without quotes.
- `-- @chart <type> x=<column> y=<column>[,<column>] [series=<column>] [decimals=<0 to 9>]` says how to draw the rows. The types are those of [reports](#charts). A column name with spaces goes between double quotes. In the Chart tab of the interface, <kbd>c</kbd> changes this line with a form.

In the SQL, `:name` stands for the value of a parameter. The value is sent apart from the statement and never becomes a part of its text. Add a cast, as in `:since::date`, when the server cannot tell the type. MySQL, MariaDB and SQLite have no `::`: write `CAST(:since AS DATE)` for the first two. For SQLite, write `CAST(:least AS INTEGER)` where a number is compared with something else than a column, [such as a count](faq.md#why-does-a-parameter-find-nothing-in-a-sqlite-file).

```sh
postuisql snippets run sales/revenue --profile shop --param since=2026-06-01
```

In the interface, the Queries & reports panel lists the snippets (`◇`) and the reports (`▦`) of both places. `+yours` means that you have a file of the same name in your home directory, which is not used.

| Keys | What they do |
| --- | --- |
| `Enter` | Open the snippet, or the report |
| `n` | Create a snippet, in the folder of the cursor |
| `r` | Rename it. The folders are a part of the name |
| `y` | Copy the SQL of the snippet |
| `dd` | Delete it, after a question |

`:w` saves the snippet that is open, and `:saveas sales/revenue` saves any other query as a snippet, in the repository or in your home directory. If another program changes the file, PostuiSQL reads it again, unless you have changes that are not saved: `:w` then asks what to do. Quitting with `q` or `:q` asks before such changes are lost, and `:q!` does not.

## Layouts

A layout says where the six panels are, how large, and which ones are hidden. It is one line, with the numbers that the panels have in their border. [Layout](layout.md) explains it with drawings, and has the keys and the mistakes. The `[layout]` section of `config.toml` gives names to layouts, for you or for everyone who works on the repository:

```toml
# .postuisql/config.toml
[layout]
default = "1/2/3/4 | 5/6"
focus = "5 | 6"
review = "2/5 | 6"
large = "(1/2/3/4):40 | 5:30%/6"
```

| In the line | What it does |
| --- | --- |
| `5 \| 6` | puts panels side by side |
| `5/6` | puts one above the other. It groups first: `2/5 \| 6` has 2 above 5 on the left, and 6 on the right |
| `6/(2 \| 5)` | groups panels: here 6 is above, and 2 and 5 share the row below |
| `5:12/6` | gives a size to a panel, borders included: rows between `/`, columns between `\|` |
| `(1/2):40 \| 6` | gives a size to a group |
| `5:30%/6` | gives a size as a percentage of the height, or of the width between `\|` |
| `2/-3/5` | hides panel 3, and keeps its place. A panel that is left out is hidden too |

- `default` is the layout that PostuiSQL starts with. Without this line, it is the one of the example. The other names are yours to choose: a letter first, then letters, digits, `-` and `_`. Only `reset` cannot be one.
- A part without a size follows the size of the terminal and what the panels hold.
- When the repository and you have a layout of the same name, the one of the repository is used. The other names of both are all there.
- A line with a mistake is left out, and the message says in which file, on which line and at which character it is. The other layouts still work. If it is `default`, yours is used in place of the one of the repository, or else the built-in one.

In the interface:

| What you type | What it does |
| --- | --- |
| `:layout review` | goes to the layout of that name |
| `:layout 2/5 \| 6` | uses a layout that has no name |
| `:layout` | shows the line of the layout you have, to copy it into `config.toml` |
| `:layout reset` | forgets what you changed, and goes back to the layout as `config.toml` has it |
| <kbd>Ctrl+w Space</kbd> | goes to the next name: `default`, then the others in the order of the files |

`~/.postuisql/state/panels.json` remembers what you have when you quit, for every connection:

```json
{ "name": "review", "layout": "(2/5):70 | 6", "sidebar": [1] }
```

- `"name"` is the layout you went to. It is not there for `default`.
- `"layout"` is there once you change that layout with keys, or use one that has no name. It wins over `config.toml` until you go to a layout by its name or type `:layout reset`. Without it, an edit of `config.toml` is followed the next time PostuiSQL opens.
- `"sidebar"` has the panels that <kbd>Ctrl+w s</kbd> hides, to show the same ones again.

A line in `"layout"` that has a mistake counts as none. You do not have to write this file, and removing it brings `default` back. The file of an older version, which has two sizes, is still read.

## Reports

A report is a `.toml` file directly in `reports/`, and its name is that of the file without `.toml`. It is made of blocks, which each run a query:

```toml
# .postuisql/reports/sales-dashboard.toml
title = "Sales dashboard"
refresh = "60s"

[params]
since = "2026-01-01"

[[blocks]]
title = "Pending orders"
sql = "SELECT count(*) AS orders FROM orders WHERE status = 'pending'"
type = "value"
y = "orders"
row = 1

[[blocks]]
title = "Revenue by month"
query = "queries/sales/revenue.sql"
type = "bar"
x = "month"
y = ["revenue"]
row = 1
width = 2
```

| Key | What it is |
| --- | --- |
| `title` | The title of the report. Without it, its name is used |
| `refresh` | The time between two refreshes in the interface, from `"1s"` to `"24h"` |
| `[params]` | Values for the `:name` parameters of the blocks: text, numbers or booleans |

Each `[[blocks]]` has:

| Key | What it is |
| --- | --- |
| `query` or `sql` | The path of a snippet from `.postuisql/`, or a statement. One of them is required |
| `type` | How to draw the rows: see below. Required |
| `title` | The title of the block |
| `x`, `y`, `series` | The columns to draw. `y` is a name or a list of names |
| `decimals` | The number of decimals, from 0 to 9, for `value` and `table` |
| `row` | Blocks with the same number stand side by side. 1 when missing |
| `width` | The share of the row that the block takes. 1 when missing |

A parameter has the value of `[params]`, or else the default of the snippet.

In the interface, `:report sales-dashboard` opens it in place of the SQL and Results panels, and `:report` alone lets you choose one. It asks for the values of the parameters, then runs the queries one after another. They can only read. `r` runs them again, `Enter` opens the query of a block in the SQL panel, `z` shows a block full screen, and `Esc` closes the report.

You do not have to write the file yourself. `R` in the Queries & reports panel creates a report, without blocks. In the report:

| Keys | What they do |
| --- | --- |
| `a` | Add a block, from a snippet or with SQL of its own |
| `e` | Edit the block |
| `dd` | Remove the block, after a question |
| `H` `L` | Move the block to the left or to the right |
| `J` `K` | Move the block down or up: first to a row of its own, then into the next row |
| `<` `>` | Make the block narrower or wider than the others of its row |

Each change is saved in the file at once, and keeps your comments. If someone else changed the blocks in the meantime, PostuiSQL does not overwrite them: it asks you to open the report again.

On the command line:

```sh
postuisql reports run sales-dashboard --profile shop
```

The command prints the rows of each block. It draws no chart.

### Charts

| Type | What it draws | Columns |
| --- | --- | --- |
| `bar` | One bar per `y` column for each row | `x`, `y` |
| `stacked-bar` | The same, one on top of the other | `x`, `y` |
| `hbar-stacked` | One horizontal bar with the share of each part, instead of a pie | `y` |
| `line` | A line per series | `x`, `y` |
| `area` | The same, filled down to zero | `x`, `y` |
| `value` | One large number. A second `y` column is what it is compared with | `y` |
| `table` | The first rows | none |

With `series`, the values of that column are the series.
