# Questions

## Which versions of PostgreSQL work?

PostgreSQL 14 and later. The tests run on PostgreSQL 18.

## Can I try it without a database?

Yes. `postuisql --demo` opens the interface on sample data in memory, with your settings and your keys. Nothing is saved, except the files you export.

## Where are my passwords?

In the keychain of your system, if you accepted to save them there. Otherwise PostuiSQL reads `PGPASSWORD` or your pgpass file, or asks. They are never written in the files of `.postuisql/`. See [Passwords](files.md#passwords).

## PostuiSQL says that the keychain is not available. What can I do?

On Linux, install the `secret-tool` command, which is in the package `libsecret-tools` or `libsecret`. It also needs a running keyring, such as GNOME Keyring or KWallet. Over SSH or in a container there is usually none: use a pgpass file, which only you can read (`chmod 600 ~/.pgpass`).

## How do I protect a production database?

Give its profile `read_only = true`, and connect with a role that cannot write. The first refuses every write, on the server too. The second still holds with another client. See [Read-only profiles](files.md#read-only-profiles).

## Can I let an AI agent use it?

Yes. Tell the agent to run `postuisql agent-guide`, which prints everything it needs: the commands, the output, the exit codes and the safety rules. The same text is in [cli.md](cli.md).

Commands only read, unless `--write` is given. An agent that can run any command can add `--write` itself, so give it a read-only profile when it has no reason to write.

## Which files do I commit?

The `.postuisql/` directory of your repository: profiles, snippets, reports and settings that are useful to your team. It holds no password. What is only for you goes in `~/.postuisql/`.

## Can I change the keys and the colours?

Yes, in `config.toml`. See [keys.md](keys.md) and [config.md](config.md). In the interface, <kbd>?</kbd> lists the keys in force.

## The mouse no longer selects text in my terminal

PostuiSQL takes the mouse while it is open: a click goes to a panel, a row, a cell or a tab, and the wheel scrolls what is under the pointer. Hold Shift to select text as usual, or Option in iTerm2 and in the Terminal of macOS. To leave the mouse to the terminal, write `mouse = false` in the `[ui]` section of `config.toml`.

## The colours look wrong

Start with `postuisql --theme terminal`, which uses the 16 colours of your terminal. If you prefer it, write `theme = "terminal"` in the `[ui]` section of `config.toml`. There is also a `light` theme.

## A key does nothing, or lines are drawn as boxes

Some terminals keep a key for themselves, and some fonts lack a character. [Terminals](terminals.md) gives another key for each of those, and the setting that draws everything in ASCII.

## Does it run on Alpine Linux?

The executable does not: it needs glibc 2.31 or later. The npm package runs there on Node 24.

## macOS or Windows warns about the executable

The executables are not signed by a developer that these systems know. The install script compares the checksum of what it downloads with the one of the release. You can also [run PostuiSQL from its source](CONTRIBUTING.md#run-it-from-the-source).

## Why is there no pie chart?

Lengths are easier to compare than angles, above all in a terminal. `hbar-stacked` shows the same shares in one horizontal bar. See [Charts](files.md#charts).
