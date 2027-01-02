# Questions

## Which versions of PostgreSQL work?

PostgreSQL 14 and later. The tests run on PostgreSQL 18.

## Does it open MySQL and MariaDB?

Yes: `postuisql mysql://ada@localhost/shop`, `postuisql mariadb://ada@localhost/shop`, or [a profile](files.md#mysql-and-mariadb-profiles). It needs MySQL 5.7, MariaDB 10.2, or a later version. The tests run on MySQL 8.4 and 9, and on MariaDB 10.11 and 11. Name the right one of the two: they do not read SQL in the same way.

Most of PostuiSQL works the same there. [Known limits](../README.md#known-limits) lists what does not, and these questions explain the main ones:

- [MySQL asks for the password itself. What does it mean?](#mysql-asks-for-the-password-itself-what-does-it-mean)
- [Which tables cannot undo a change?](#which-mysql-and-mariadb-tables-cannot-undo-a-change)
- [What does a read-only profile not protect?](files.md#read-only-profiles)

## MySQL asks for the password itself. What does it mean?

Most logins only send a proof that you know the password. Some need the password itself: the accounts of `sha256_password` and `mysql_clear_password`, and those of `caching_sha2_password`, the usual ones since MySQL 8, the first time that they log in after the server has started.

PostuiSQL sends it when the certificate of the server proves which server it is, and through a Unix socket when you allow it. Otherwise it refuses, because another computer could be answering in its place, and nothing is sent. You can then:

- write `sslmode = "verify-full"` and the certificate of its authority as `sslrootcert` in the profile, which is the safe way;
- or write `allow_cleartext_password = true` in the profile, when you trust the network, as for a server in a container of your own computer. It is "Cleartext password" in the form, and `?allow_cleartext_password=true` at the end of a URL.

With the second one, a message says so each time that the password was sent over the network.

## Which MySQL and MariaDB tables cannot undo a change?

Those whose storage engine has no transactions, such as MyISAM, Aria and MEMORY. InnoDB, the usual one, has them. In the others, each statement is written as soon as it runs, and nothing takes it back:

- The review of your changes names these tables before you apply anything. Their changes run last. If one fails, those before it stay, and a message lists them.
- `:import <path>` writes the rows one by one. If it fails or is cancelled, the rows before stay, and a message gives their number.
- `ROLLBACK` does not take back what was written there. Neither does `:explain analyze`, when a function of the query writes there.
- What a trigger writes in such a table stays too, and no message says it.

With GTIDs, which MySQL 9.7 and later turn on by default, the server refuses a transaction that writes both in such a table and in one of InnoDB. Nothing is written then, and the message asks you to apply the changes of that table apart.

## Does it open SQLite files?

Yes: `postuisql notes.db`, or [a profile with the path of the file](files.md#sqlite-profiles). The version of SQLite is the one inside PostuiSQL, shown on the line above the last one of the screen, so there is nothing to install. The file must exist: PostuiSQL does not create one.

Most of PostuiSQL works the same on a SQLite file. [Known limits](../README.md#known-limits) lists what does not, and these questions explain the main ones:

- [Why can I not edit this cell?](#why-can-i-not-edit-this-cell)
- [What is the column rowid?](#what-is-the-column-rowid-in-a-sqlite-table)
- [Why does a parameter find nothing?](#why-does-a-parameter-find-nothing-in-a-sqlite-file)
- [What do I lose when I cancel a statement?](#what-do-i-lose-when-i-cancel-a-statement-on-a-sqlite-file)
- [The file is locked. What can I do?](#the-sqlite-file-is-locked-what-can-i-do)

## Can I try it without a database?

Yes. `postuisql --demo` opens the interface on sample data in memory, with your settings and your keys. Nothing is saved, except the files you export.

## Where are my passwords?

In the keychain of your system, if you accepted to save them there. Otherwise PostuiSQL reads `PGPASSWORD` or your pgpass file, or `MYSQL_PWD` for MySQL and MariaDB, or asks. They are never written in the files of `.postuisql/`. See [Passwords](files.md#passwords).

## What does channel_binding protect?

A connection can be encrypted and still go to the wrong computer: with `sslmode = "require"`, any certificate is accepted. Someone between you and the server can then decrypt what you send, and pass your login on. With channel binding, the login is only good for the certificate that PostuiSQL received, so the real server refuses it when that is not its own.

It needs PostgreSQL 11 or later, an encrypted connection, and a password that the server stores for SCRAM, which is the usual way since PostgreSQL 14. `channel_binding` is a key of [a profile](files.md#profiles), an option of a URL (`?channel_binding=require`), and "SSL binding" in the form:

- `prefer`, the default, uses it when the server offers it.
- `require` refuses to log in without it, and then no password is sent.
- `disable` never uses it.

It is no replacement for `sslmode = "verify-full"`, which refuses the wrong computer before the login.

## PostuiSQL says that something decrypts what I send. What can I do?

The encrypted connection ends somewhere before the server. On a network that you do not know, do not connect: someone may be listening. It can also be a proxy or a load balancer of your company or of your hosting provider, with a certificate of its own. If you trust it, write `channel_binding = "disable"` in the profile, or `?channel_binding=disable` at the end of the URL.

Another message says that the login is not bound to the certificate of the server. You are connected, but the certificate is signed in a way that does not allow it, such as Ed25519. Use one signed with RSA or ECDSA on the server, or `channel_binding = "disable"` to no longer see the message. You only see it where PostuiSQL runs on Node. The executables cannot encrypt a connection to a server with an Ed25519 certificate: they refuse it, or with `sslmode = "prefer"` go on without encryption and say so.

## PostuiSQL says that it connected without encryption. What can I do?

With `sslmode = "prefer"`, the default, PostuiSQL encrypts the connection when it can, and goes on without when it cannot, as `psql` does. What you send and receive can then be read on the network. The message appears when the server offered encryption but it failed, or when the rules of a PostgreSQL server refused the encrypted connection. It gives the reason. Commands such as `postuisql query` write it on stderr, and their output and exit code stay the same. Nothing is said about a server that offers no encryption.

To never connect this way, write `sslmode = "require"` in the profile, or `?sslmode=require` at the end of the URL: the connection is then refused. `verify-full` also checks that it is the right server. To get the encryption back, look at the reason: often it is the certificate of the server, such as one signed with Ed25519, which the executables cannot use.

## Does it read DATABASE_URL and `.env`?

Yes, when you start it without a profile or a URL. The connection of `DATABASE_URL`, or else of the nearest `.env` file up to the root of the repository, is the last row of the Profiles panel, marked `temp`. Press <kbd>Enter</kbd> to connect. Nothing about it is saved unless you press <kbd>y</kbd> to make a profile of it, and its password is never written. The options that Prisma adds to the URL, such as `schema`, are ignored with a warning. Commands such as `postuisql query` take a saved profile only.

A URL of MySQL or MariaDB is offered in the same way: `mysql://ada@localhost/shop`. Write `mariadb://` for a server of MariaDB.

For a SQLite file, write `sqlite:` before its path, as in `DATABASE_URL=sqlite:data/notes.db`. In a `.env` file, the path starts from the directory of that file. Nothing is offered when the file is not there, or when the URL starts with `file:`, as Prisma writes it: open the file by its path instead.

## PostuiSQL says that the keychain is not available. What can I do?

On Linux, install the `secret-tool` command, which is in the package `libsecret-tools` or `libsecret`. It also needs a running keyring, such as GNOME Keyring or KWallet. Over SSH or in a container there is usually none: use a pgpass file, which only you can read (`chmod 600 ~/.pgpass`), or `MYSQL_PWD` for MySQL and MariaDB.

## How do I protect a production database?

Give its profile `read_only = true`, and connect with a role that cannot write. The first refuses every write, on the server too. The second still holds with another client, and on MySQL and MariaDB it covers what the first cannot. See [Read-only profiles](files.md#read-only-profiles).

## When is a change written?

What you add, edit or delete in the grid waits in the Changes panel. <kbd>a</kbd> there, or `:w`, shows the SQL, and nothing is written before you apply it. <kbd>u</kbd> takes back the last step.

The SQL that you run in the SQL panel is committed at once, unless you start a transaction with `BEGIN`. `:import <path>` writes the rows of the file in one transaction, after it has shown you the first ones. Some tables of MySQL and MariaDB [have no transactions](#which-mysql-and-mariadb-tables-cannot-undo-a-change). There, `CREATE`, `ALTER` and `DROP` also commit the transaction that is open, and PostuiSQL asks first.

## Why can I not edit this cell?

A cell can be edited when it comes from a column of a table, and the primary key of that table is among the columns of the result. The value of an expression, the rows of a view and those of a table without a primary key cannot. When you try, the status line says why. Nothing can be edited with a read-only profile.

A SQLite file has two differences. A table without a primary key can be edited, because SQLite numbers its rows: see [the column rowid](#what-is-the-column-rowid-in-a-sqlite-table). And these cells are locked too:

- those of a virtual table, such as a full-text search, and of the tables where it keeps its data;
- those of the tables of SQLite itself, such as `sqlite_sequence`;
- a text whose bytes are not valid UTF-8, which would be damaged if it was written back.

To change them, write the statement in the SQL panel.

## What is the column rowid in a SQLite table?

The number that SQLite gives to each row. PostuiSQL opens a table that has no primary key with `SELECT rowid, *`, so that it knows which row you edit or delete. Without that column in the result, the rows cannot be changed.

It is not a column of the table, so rows copied or exported as SQL cannot have it: <kbd>zc</kbd> hides it first. CSV and JSON take it as it is.

## Why does a parameter find nothing in a SQLite file?

A parameter is sent as a text. SQLite turns it into a number when it is compared with a column of numbers, as in `WHERE id = :id`, but not with the result of a function or a calculation, and there a number is never equal to a text. Say the type yourself: `HAVING count(*) >= CAST(:least AS INTEGER)`.

## What do I lose when I cancel a statement on a SQLite file?

SQLite gives no other way to stop a statement than to close the file, so PostuiSQL closes it and opens it again. What was written and committed is safe. An open transaction is undone, and temporary tables, attached files and the settings made with `PRAGMA` are gone: a message says so when there were some. The Schema panel still lists the temporary tables until you press <kbd>R</kbd> there.

## The SQLite file is locked. What can I do?

Another program is writing to it. PostuiSQL waits for 5 seconds, then says so, and nothing is written. Try again when the other program is done, or end the transaction that it left open. It can be PostuiSQL itself, in another terminal where you typed `BEGIN`.

## Can I let an AI agent use it?

Yes. Tell the agent to run `postuisql agent-guide`, which prints everything it needs: the commands, the output, the exit codes and the safety rules. The same text is in [cli.md](cli.md).

Commands only read, unless `--write` is given. An agent that can run any command can add `--write` itself, so give it a read-only profile when it has no reason to write.

## Which files do I commit?

The `.postuisql/` directory of your repository: profiles, snippets, reports and settings that are useful to your team. It holds no password. What is only for you goes in `~/.postuisql/`.

## Can I change the keys and the colours?

Yes, in `config.toml`. See [keys.md](keys.md) and [config.md](config.md). In the interface, <kbd>?</kbd> lists the keys in force, and <kbd>/</kbd> searches the list.

## How do I get my panels back?

Type `:layout reset`. It forgets what you moved, resized or hid since you went to the layout you are on. To go to the layout you start with, type `:layout default`.

To show one hidden panel, press <kbd>g1</kbd> to <kbd>g6</kbd>, with its number: the last line of the screen says which ones are hidden. <kbd>Ctrl+w s</kbd> shows those on the left together. When one panel has the whole screen, <kbd>+</kbd> shows the others again. See [Layout](layout.md#go-back-to-the-first-layout).

## How do I share a layout with my team?

Place the panels, type `:layout`, and copy the line that it shows to the `[layout]` section of `.postuisql/config.toml` in your repository, with a name:

```toml
[layout]
review = "2/5 | 6"
```

Commit the file. Everyone who opens PostuiSQL in the repository can then type `:layout review`. With the name `default`, it is the layout they start with, unless they have changed theirs. See [Give names to layouts](layout.md#give-names-to-layouts).

## Why did a panel leave the screen?

- The terminal is too small for every panel of your layout. Those you used the longest ago leave, and come back when it is larger. <kbd>g1</kbd> to <kbd>g6</kbd> show them now. See [The terminal is too small](layout.md#the-terminal-is-too-small).
- It is hidden: <kbd>Ctrl+w c</kbd> hides the panel you are in, and <kbd>Ctrl+w s</kbd> those on the left. The last line of the screen has the keys that show them.
- A report is open. It takes the place of the SQL and of the results, until <kbd>Esc</kbd> closes it.
- Another panel has the whole screen. <kbd>+</kbd> puts the others back.

## The mouse no longer selects text in my terminal

PostuiSQL takes the mouse while it is open: a click goes to a panel, a row, a cell or a tab, and the wheel scrolls what is under the pointer. Hold Shift to select text as usual, or Option in iTerm2 and in the Terminal of macOS. To leave the mouse to the terminal, write `mouse = false` in the `[ui]` section of `config.toml`.

## The colours look wrong

Start with `postuisql --theme terminal`, which uses the 16 colours of your terminal. If you prefer it, write `theme = "terminal"` in the `[ui]` section of `config.toml`. To see the other themes, type `:theme`: the interface changes as you move in the list.

## A key does nothing, or lines are drawn as boxes

Some terminals keep a key for themselves, and some fonts lack a character. [Terminals](terminals.md) gives another key for each of those, and the setting that draws everything in ASCII.

## Does it run on Alpine Linux?

The executable does not: it needs glibc 2.31 or later. The npm package runs there on Node 24.

## macOS or Windows warns about the executable

The executables are not signed by a developer that these systems know. The install script compares the checksum of what it downloads with the one of the release. You can also [run PostuiSQL from its source](CONTRIBUTING.md#run-it-from-the-source).

## On Windows, PostuiSQL cannot save, or left a folder named `JosÃ©`

Versions 0.1.0 to 0.1.2 could not save a file whose path has an accent or another character that is not ASCII, such as `C:\Users\José`. Update PostuiSQL.

Those versions could also create a folder with a garbled name beside the right one. The new version does not read it. No profile, snippet or report was saved there: at most a history of your statements, in `.postuisql\state`. You can delete that folder.

## On Windows, can a repository that I cloned run a program?

Not by being there. Up to version 0.3.0, it could: <kbd>Ctrl+e</kbd> started the editor by its name, and Windows looks for a name in the current folder first. A `notepad.exe` or a `code.cmd` in the folder where you started PostuiSQL ran in place of your editor, unless your editor was set with its full path. Update PostuiSQL. Until then, set `NoDefaultCurrentDirectoryInExePath` to `1` in your environment variables, or do not press <kbd>Ctrl+e</kbd> in a repository that you do not trust. The clipboard and the keychain did not have this problem, nor did macOS and Linux.

PostuiSQL now only starts what is in your `PATH`. Two things stay yours to decide:

- An entry of `PATH` such as `.` still lets the editor be found in the current folder. Remove it if you have one.
- In a terminal opened inside the editor, `cmd.exe` runs a program of the current folder as `.\tool`, no longer as `tool`.

## Why is there no pie chart?

Lengths are easier to compare than angles, above all in a terminal. `hbar-stacked` shows the same shares in one horizontal bar. See [Charts](files.md#charts).
