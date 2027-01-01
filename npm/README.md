# PostuiSQL

A PostgreSQL client for the terminal with vim-style keys. It opens MySQL, MariaDB and SQLite too.

```sh
npx @postuisql/cli --help     # run it without installing it
npm install -g @postuisql/cli # or install the postuisql command
```

npm installs a native executable on macOS (arm64, x64), Linux with glibc (x64, arm64) and Windows (x64). Elsewhere, or with `--omit=optional`, the same program runs on Node 24 or later, and needs 24.15 for a read-only profile of a SQLite file. The executable itself needs macOS 14, or glibc 2.31.

The source, the issues and the executables without npm are on [GitHub](https://github.com/Kittease/PostuiSQL).
