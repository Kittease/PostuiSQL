# PostuiSQL specification

PostuiSQL is a PostgreSQL client for the terminal with vim-style keys. It should feel like LazyGit and do what PHPMyAdmin, Supabase Dashboard and Prisma Studio do. It is built for its author's daily use first and published as open source (MIT).

This document records the decisions taken before the backlog was written. A ticket may refine a detail; it may not contradict a decision here without updating this file in the same branch.

## Product decisions

- **Table = query.** Opening a table writes `SELECT * FROM schema.table;` into the SQL panel and shows the rows in the Results panel. Filtering and sorting rewrite that SQL, so the statement on screen is always what produced the rows.
  - A filter only removes rows from the result and a sort only reorders them. A query of plain columns from one table is edited in place; any other, `LIMIT` and `DISTINCT` included, becomes `SELECT * FROM (<query>) AS q WHERE ...`. Removing the last filter and sort unwraps it.
  - A table without a primary key, in an engine that numbers its rows, is opened with that number: `SELECT rowid, * FROM main.logs;`. Without it, none of its rows could be edited.
- **Change queue.** Inserts, edits and deletes are queued and marked in the grid. Nothing is written until the user reviews the exact SQL and applies it in one transaction. The queue is global across tables, with undo (`u`) and redo (`Ctrl+r`).
- **Conflicts.** Each queued statement matches the row's key and the original values of the touched columns. If a row changed elsewhere, the whole apply is rolled back and the report names the row.
- **Results are editable** unless the profile is read-only. A cell is editable when Postgres reports its source table and column and that table's primary key is in the result. Other cells are locked and say why.
- **Read-only profiles** disable editing entirely and are enforced on the server session too. There is no "production" tag: a profile is read-only or it is not.
- **Several connections**, nine at most, one of them on the screen: every key acts on that one alone. See "Several connections".
- **Passwords** live only in the OS keychain (macOS Keychain, Linux Secret Service, Windows Credential Manager). Fallbacks: `PGPASSWORD`, pgpass, a prompt. PostuiSQL never writes a password to a file.
  - The keychain is reached through the tool of each system (`security`, `secret-tool`, Windows PowerShell), with passwords on standard input and output only, never in process arguments.
  - An entry is filed under `PostuiSQL` and `user/<profile>`, or `repo:<directory>/<profile>` so that a cloned repository cannot receive the password of another one.
  - Resolution order: keychain, `PGPASSWORD`, pgpass, prompt. An unavailable keychain is reported and skipped.
- **SSL** modes `disable`, `prefer` (default), `require`, `verify-ca`, `verify-full`, with the meaning libpq gives them.
  - `prefer` tries again without encryption when the server fails to set it up, or when its rules refuse an encrypted connection. It does not after a wrong password. `Connection.warnings` then says why, and that `sslmode=require` would refuse it: on stderr for a command, as a message in the UI. A server that offers no encryption gives no warning. The client of MySQL and MariaDB does the same when the encryption fails.
  - `require` accepts any certificate, unless `sslrootcert` names authorities to check it against. A Unix socket is never encrypted.
  - **Channel binding** (`channel_binding`: `prefer` by default, `require`, `disable`, as libpq) is `SCRAM-SHA-256-PLUS` with `tls-server-end-point`. `require` sends nothing about the user without encryption, and no password unless the server offers it. Our own rules, where libpq differs:
    - When the server refuses what the client said about channel binding, someone is in between: `sslmode=prefer` then does not try again without encryption, and the message says it.
    - With `prefer`, a certificate that gives no hash, such as one signed with Ed25519, does not make the login fail: it goes on without channel binding, and `Connection.warnings` says so. This is for Node: the TLS of scriptc 0.6.0 cannot agree with a server that has an Ed25519 certificate.
  - A password the server asks for in clear text on an unencrypted connection is sent, as libpq does, and `Connection.warnings` says so.
- **Paging.** Continuous virtual scrolling with windowed fetches; `G` reaches the real last row. Explicit pages are the accepted fallback if performance targets cannot be met.
- **Snippets and reports** are files that can be committed and shared with a team.
- **Agents are first-class users** through a documented CLI.
- **Everything is configurable**: keys, theme, mouse.
- **Platforms:** macOS (arm64, x64), Linux (x64, arm64), Windows (x64). Distributed as native binaries on GitHub Releases, an install script, and npm (`npx @postuisql/cli`).
- **Server versions:** PostgreSQL 14 and later, tested on 18.
- **Other engines.** PostuiSQL is for PostgreSQL. It opens MySQL, MariaDB and SQLite files too, the servers with a client of our own, and only as long as nothing gets worse for PostgreSQL users: see "Engines".

Out of v1 (tickets exist in the Backlog lane): UI-driven DDL, admin screens, SSH tunnels, advanced vim (repeat, registers, macros), MCP server, package managers, several connections at once (built since, see its section), COPY protocol.

## Layout

The user decides where each panel is, how large, and whether it is shown.

The approved prototype is in `prototype/` (`node prototype/app.ts`). It is the visual reference of the default layout.

```
╭─ 1 Profiles ──────╮╭─ 5 SQL · orders ─────────────────────────╮
│ ● shop-local repo ││ 1   SELECT *                             │
╰───────────────────╯│   1 FROM public.orders;                  │
╭─ 2 Schema ────────╮╰──────────────────────────────────────────╯
│ ▾ public          │╭─ 6  Results  Structure  Chart  Explain  … ╮
│   orders     1.0M ││   ◻   id pk  customer_id fk  status  …   │
╰───────────────────╯│ ~ ◻   1042            17 →  refunded …   │
╭─ 3 Changes (1) ───╮│                                          │
╰───────────────────╯│                                          │
╭─ 4 Queries & rep… ╮│                                          │
╰───────────────────╯╰────────── row 1 of ~1.0M · status … 42 ms ╯
 NORMAL  shop-local › public.orders  1 queued
 i edit · o new · dd delete · Space select · f filter · ? help
```

- The panels are **1 Profiles**, **2 Schema**, **3 Changes**, **4 Queries & reports**, **5 SQL** and **6 Results**. Their numbers never change, wherever they are: they are those of the default layout, down the left column, then down the right one. Panels 1 to 4 are the *lists*.
- Results tabs: Results, Structure, Chart, Explain, Relations (Structure only for a table or a query that gave columns, Relations only for a table).
- Bottom: a status line (mode, profile, open object, read-only badge, queued count, pending keys, notifications) and a hint line (or the `:` command line). They are not a part of the layout.
  - A message that does not fit in the status line is written in full above it, over the whole width. The panels give it the rows, and get them back when it leaves. It has at most 5 rows, and leaves at least 12 to the panels: the end of a longer one is in `:messages`.
- The smallest terminal is 60x16. Below, a single message asks for more room.
- A terminal can have fewer colours, glyphs and keys than the prototype uses. `docs/terminals.md` says what was checked in which one, and how.
- Grid row marks: `+` new, `~` changed, `-` deleted. Meaning never relies on colour alone.

### The tree

- A layout is a tree. A leaf is a panel. A node is a row, whose parts are side by side, or a column, whose parts are one above the other. The parts are panels, or nodes of the other kind: a row in a row is one row, and a node with one part is that part.
- Each of the six panels is in the tree exactly once. A hidden panel keeps its place, so there is always one to show it in. A panel is never there twice, and several panels never share a place as tabs: the buffers and the results already have tabs.
- Hiding a panel does not change the tree: its neighbours take its room, and give it back.
- At least one panel is shown, and the focus is never on a hidden one.
- `Ctrl+h/j/k/l` follow the tree: they go to the next part on that side, in the nearest row or column that has one. In a part with several panels, they go to the nearest one along the way, and to the one that had the focus last across it. A count is a number of moves, and stops at the last panel. `Tab` follows the numbers. Both skip hidden panels.
- The default layout is `1/2/3/4 | 5/6`, made from the `place` of the panel files. It draws exactly what `v0.1.0` draws, at every size.
- In the code, a `PanelLayout` (`src/core/panel-layout.ts`) knows panels by their numbers. `placeLayout` (`src/ui/place-layout.ts`) places any of them by the rules of "Sizes", in a rect that has room for its least sizes: "No room" says what happens otherwise. The state has the name of the layout in `panelSizes.name`, and the layout that the user changed, or null, in `panelSizes.layout`: read the one in use with `chosenLayout`, and replace it with `changeLayout` or `chooseLayout` (`src/ui/panel-sizes/arrangement.ts`). The functions that change a layout, such as `withHidden` and `withPanelAtEdge`, are in `src/core/panel-layout-edit.ts`. `isShown`, `showPanel` and `hidePanel` (`src/ui/panel-sizes/arrangement.ts`) are for the code that only knows a panel. `panelBeside` (`src/ui/walk-layout.ts`) finds the panel on one side of another, from `recentPanels` of the state: every panel, in the order in which they had the focus, the last one first.

### Writing a layout

A layout is written in the same way in `config.toml`, after `:layout` and in `state/panels.json`. `parsePanelLayout` reads its line and `writePanelLayout` writes it (`src/core/panel-layout.ts`).

A layout is one line. `|` puts parts side by side, `/` puts them one above the other and binds more tightly, and parentheses group. A size follows its part after a colon.

| Line | What it is |
| --- | --- |
| `1/2/3/4 \| 5/6` | the default layout |
| `5 \| 6` | the query on the left, its results on the right |
| `2/5 \| 6` | the schema above the SQL, the results on the whole right |
| `6/(1/2/3/4 \| 5)` | the results over the whole width, the rest below |
| `(1/2/3/4):40 \| 5:30%/6` | the default layout, with lists of 40 columns and SQL on 30 % of the height |

The grammar, where blanks can be anywhere except inside a number:

```
layout = row
row    = column { "|" column }
column = part { "/" part }
part   = ( panel | "(" row ")" ) [ ":" size ]
panel  = [ "-" ] number            1 to 6
size   = number [ "%" ]            1 to 9999, or 1% to 100%
```

- A size is a number of columns in a row and of rows in a column, borders included, or a percentage of that row or column. A part without one is automatic.
  - It is the size of the part right before it: in `1/2:9 | 6`, 2 has 9 rows. The width of a whole column needs parentheses: `(1/2):40 | 6`.
- Parentheses that change nothing are accepted, and are not written back: `(5) | (6)` is `5 | 6`, and `2 | (5 | 6)` is `2 | 5 | 6`.
- `-` before a panel hides it where it is: `2/-3/5 | 6`. It hides one panel, never a group. A panel that is not in the line is hidden too. When it is shown:
  - The missing lists are in a column on the far left, in the order of their numbers.
  - 5 is right above 6, and 6 right below 5. In a row, the two share the width that the one in the line has there.
  - Both are in a column on the far right, 5 above 6, when neither is there.
- A line that is written reads back as the same layout. It leaves out the hidden panels that reading puts back in the same place: `5 | 6` stays `5 | 6`, and `1/2/3/4 | -5/6` becomes `1/2/3/4 | 6`.
- These are mistakes. Each has a message that says at which character it is and what to write instead (`panel-layout.test.ts` has them all):

  | Mistake | Example |
  | --- | --- |
  | no panel at all | an empty line |
  | a panel written twice | `5 \| 6/5` |
  | a number that is no panel | `5 \| 7` |
  | a parenthesis that is not closed, or was never opened | `6/(1/2 \| 5`, `1/2) \| 5` |
  | a size of 0, or too large | `5:0 \| 6`, `5:101% \| 6` |
  | a `:` without a size | `5: \| 6` |
  | two sizes for one part | `(5:30):20 \| 6` |
  | a size for a row inside a row, or a column inside a column, which are one | `2 \| (5 \| 6):40` |
  | a size for the whole layout | `(5 \| 6):40` |
  | only hidden panels | `-5 \| -6` |
  | a separator with nothing before or after it | `5 \|` |
  | two parts with nothing between them | `5 6` |
  | a `-` before anything else than a number | `-(1/2) \| 5` |
  | more than 10 parentheses inside one another | |
  | any other character | `sql \| 6` |

### Named layouts

In `config.toml`, each key of `[layout]` is the name of a layout, and its value a line:

```toml
[layout]
default = "1/2/3/4 | 5/6"    # what PostuiSQL starts with
focus = "5 | 6"
review = "2/5 | 6"
```

- Only `default` exists without a file, and a file can change it. A name starts with a letter and has letters, digits, `-` and `_`. `reset` is not a name.
- The layouts of a repository are added to those of the user, and win over them for the same name. The order is `default`, then the names of the user, then those that only the repository has.
- A mistake is reported with its file, its line and its key, and only that name is left out: `/work/shop/.postuisql/config.toml:7: layout.review: Panel 5 is written twice, at characters 1 and 7. Keep only one. It is ignored.` The mistakes are those of "Writing a layout", and also a name that cannot be one and a value that is not text. When a repository is wrong, the line of the user for the same name stays. When no file has a right `default`, it is the built-in one.

| What is typed | What it does |
| --- | --- |
| `:layout review` | go to a layout by its name |
| `:layout 2/5 \| 6` | use a line, which has no name. Quotes around it are accepted, as `config.toml` has them |
| `:layout reset` | go back to the layout with the name, and forget what was changed |
| `:layout` | show the layout in use, with its line as `config.toml` has it: `Layout review, changed: "(2/5):75 \| 6"` |
| `Ctrl+w Space` | go to the next name, and from the last one to `default`. A count is a number of names |

- The user is always on a name, `default` at first. What the keys change, and a line after `:layout`, are changes of that layout. Only going to a name, or `reset`, forgets them. `Ctrl+w Space` can be pressed by mistake, so the message then has what brings them back: `Layout focus. :layout (2/5):75 | 6 brings back the one you had.` It is also in `:messages`.
- The message with the name of a layout replaces the one before, so that going through several names leaves nothing to wait for.
- The focus stays where it is, or goes to the panel shown that had it last when the new layout hides its panel. `Ctrl+w s` forgets the lists that it hid in the layout before.
- While a panel is zoomed, only `:layout` alone answers. The others do nothing and say so.
- While a report is open, a layout that only shows SQL is refused, since the report hides SQL. `Ctrl+w Space` goes over it.
- `:set` does not change `[layout]`, and says that `:layout` does.
- In the code, `settings.layout` has the layouts of the files, already read. `namedLayouts` and `currentLayout` (`src/ui/panel-sizes/arrangement.ts`) add `default`, and `src/ui/panel-sizes/layouts.ts` has the key and the command.

### Sizes

What was not given a size follows the screen and the content:

- In a row that has SQL or Results, a part with only lists has 34 columns when the row has at least 120, 30 from 96, and otherwise 26. The other parts share the rest equally.
- In a column, SQL above or below Results has the height of its statement, from 8 rows to two fifths of the column. Profiles has the height of its content, up to a quarter. The other parts share the rest: Changes and Queries & reports have one share each, and any other part two. The cells that rounding leaves go to Results, or else to the last part.
- One part of each row and column takes what the others leave, and is never given a size by the keys: the one that shows Results, or else SQL, Schema, Queries & reports, Changes, Profiles. Parts without a size go first. Hidden panels do not count.
- A column with at least two lists and less than 8 rows for each of its parts is *folded*: the list that had the focus last is open, or the first one when that list is elsewhere, and the other lists have 3 rows, whatever their sizes. This holds for every column, and is what a short terminal does to the default layout below 32 rows.
- A panel has at least 26 columns, and 34 for Results. It has at least 3 rows, 5 for SQL and 7 for Results: what the smallest terminal gives them in the default layout. A size that the screen has no room for is reduced on the screen only, and comes back with the room.

`Ctrl+w >` and `<` move the border on the right of the panel, or on its left when it is the last one. `Ctrl+w +` and `-` do it for the border below, or above. The border is that of the nearest row, or column, where the panel has a neighbour. A count is a number of columns or rows.

- Only that border moves: the other parts of the row or column are given the sizes they have on the screen. In `1/2/3/4 | 5 | 6`, making the lists wider takes the room of 5 and leaves 6 as it is.
- It stops where one of its two sides has its least size. When it cannot move at all, no size changes: one that the screen has no room for is kept for a larger one.
- A panel without a neighbour above or below, or in a folded column, gets wider with `+`: larger can only mean that there. So `+` in a list changes its height on a tall terminal and its width on a short one, and a report gets wider.
- When there is no border to move, a message says why. While a panel is zoomed, these keys and `Ctrl+w =` do nothing and say so.
- `Ctrl+w =` makes every size automatic, those of `config.toml` included, and moves nothing. `:layout reset` puts back those of `config.toml`.
- `resizeLayout` (`src/ui/resize-layout.ts`) moves the border of any layout.

### Hiding and showing

| Keys | What they do |
| --- | --- |
| `Ctrl+w c` | hide the panel. The focus goes to the panel shown that had it before |
| `g1` to `g6` | go to a panel, and show it when it is hidden |
| `Ctrl+w s`, `:sidebar` | hide the lists that are shown, wherever they are. When none is, show those that it hid, or else all four |

- A panel comes back where the layout has it, with the size it had, also after a restart.
- What gives the focus to a panel shows it, and only it: opening a table shows Results, and `g2` shows Schema without the other lists.
- Running or explaining a statement shows Results too, and leaves the focus where it is, or else nothing would seem to happen. It is shown when the statements start, after the questions, or when the plan is there. What cannot run, or is given up in a question, shows nothing.
- What the program does by itself shows nothing: opening the table of the last session reads its rows and leaves Results hidden, and a connection that fails leaves the focus where it is when Profiles is hidden.
- The only panel shown cannot be hidden, and a message says why. `Ctrl+w s` is refused in the same way when only lists are shown.
- The first time, a message says which keys show the panel again. Later ones say nothing: hiding three panels must not leave three messages to read. It leaves when the panel is shown again. The last line of the screen has the keys that show what is hidden: `g3 g5 show`, and `Ctrl+w s sidebar` for the lists while none is shown.
- `Ctrl+w s` remembers the lists that it hid until they are shown. One that `g2` showed by itself is hidden with the others the next time, and comes back with them. One that the layout leaves out, or that `Ctrl+w c` hid, stays hidden.
- While a panel is zoomed, `Ctrl+w c` and `Ctrl+w s` do nothing and say so. `g1` to `g6` zoom the panel they go to, and a hidden one is in its place when the zoom ends.
- A report is in the place of Results, so `Ctrl+w c` hides it as it hides Results, and `g5` or `g6` shows it again. It stays when no other panel is shown, even if closing it would bring SQL back.

### No room

A layout can need more room than the screen has: at 80 columns, `1/2/3/4 | 5 | 6` lacks 6 of the 86 that its least widths need. Some panels then leave the screen, and the others share it by the rules of "Sizes".

- The panels that had the focus the longest ago leave. They are taken from the last one that had it to the first, and each one stays when its least size fits together with those that stay before it.
  - So the panel with the focus always stays, since one panel fits on every screen, and nothing leaves that there is room for: a small panel can stay where a larger one, used after it, does not fit.
  - Going between the panels on the screen never makes one leave or come back.
- It is on the screen only: the layout does not change, nor its file, and the panels come back with the room. A panel that left gives its room to its neighbours, as a hidden one does.
- Going to a panel that has left, with `g1` to `g6`, `Tab` or `Ctrl+h/j/k/l`, brings it back in place of another one. These keys follow the whole layout, as if every panel was on the screen: at 80 columns, `Ctrl+l` goes from the lists to SQL, and from SQL to Results.
- Three other things bring a panel back, and leave the focus where it is:
  - Running or explaining a statement brings Results.
  - `Ctrl+w s` brings the lists when none of them is on the screen, and hides them when it is pressed again.
  - Moving a panel next to another one, or exchanging it with another one, brings that other one.
- Hiding a panel with `Ctrl+w c` makes room, so one that left can come back at once.
- `Ctrl+w + - < >` move the borders that are on the screen. A panel that left keeps its size.
- A message says so the first time, until the program closes: `No room for every panel: g1 to g6 show the others.` It has the keys of the user. While a panel is zoomed, it waits. It leaves when every panel is back.
- A long message above the status line can take the rows of a panel too, which comes back when the message leaves. That is not told: it only lasts as long as the message.
- The default layout fits from 60x16, with the longest message too, so nothing ever leaves it.
- In the code, `panelsWithoutRoom` (`src/ui/fit-layout.ts`) finds the panels that leave, from `recentPanels`. `placeLayout` and `resizeLayout` get them with the hidden ones. `panelsOut` (`src/ui/panel-sizes/arrangement.ts`) gives them for the state, and `bringPanels` brings some back without the focus.

### Moving panels

The keys are those of vim for its windows. They move the panel with the focus, whichever it is.

| Keys | What they do |
| --- | --- |
| `Ctrl+w H` `J` `K` `L` | put the panel at the far left, at the bottom, at the top or at the far right of the screen, over its whole height or width |
| `Ctrl+w 2 J`, and `2 Ctrl+w J` | put it below panel 2, in the room of panel 2. `H`, `K` and `L` likewise: on the left, above, on the right |
| `Ctrl+w x` | exchange it with the next part of its row or column, or with the one before when it is the last |
| `Ctrl+w 3 x`, and `3 Ctrl+w x` | exchange it with panel 3, wherever that one is |
| `Ctrl+w r` `R` | rotate the parts of its row or column forward, or back. A count is a number of times |

A count is the number of a panel, which its border shows, except for `r` and `R`. Vim has the same meaning for the count of `x`, and none for that of `H`, `J`, `K` and `L`.

From the default layout, these keys give the layouts that people ask for most:

| Layout | Keys |
| --- | --- |
| `5 \| 6`: the query on the left, its results on the right | `g6` `Ctrl+w L`, then `Ctrl+w s` |
| Schema above SQL on the left, Results on the whole right | `g6` `Ctrl+w L`, `g5` `Ctrl+w 2 J`, then `Ctrl+w c` in 1, 3 and 4 |
| `6/(1/2/3/4 \| 5)`: Results over the whole width, the rest below | `g6` `Ctrl+w K` |

`docs/layout.md` explains layouts to the users, with drawings and messages that the app makes (`scripts/layout-doc.ts`).

This is what each key gives on three layouts, with the focus on 5. In the second one, the lists that the line leaves out are hidden on the far left, and are not written here.

| Keys | `1/2/3/4 \| 5/6` | `2/5 \| 6` | `6/(1/2/3/4 \| 5)` |
| --- | --- | --- | --- |
| `Ctrl+w H` | `5 \| 1/2/3/4 \| 6` | `5 \| 2 \| 6` | `5 \| 6/1/2/3/4` |
| `Ctrl+w J` | `(1/2/3/4 \| 6)/5` | `(2 \| 6)/5` | `6/1/2/3/4/5` |
| `Ctrl+w K` | `5/(1/2/3/4 \| 6)` | `5/(2 \| 6)` | `5/6/1/2/3/4` |
| `Ctrl+w L` | `1/2/3/4 \| 6 \| 5` | `2 \| 6 \| 5` | `6/1/2/3/4 \| 5` |
| `Ctrl+w 6 L` | `1/2/3/4 \| 6 \| 5` | `2 \| 6 \| 5` | `(6 \| 5)/1/2/3/4` |
| `Ctrl+w 2 J` | `1/2/5/3/4 \| 6` | the same: it is there | `6/1/2/5/3/4` |
| `Ctrl+w 2 H` | `1/(5 \| 2)/3/4 \| 6` | `5 \| 2 \| 6` | `6/1/(5 \| 2)/3/4` |
| `Ctrl+w x` | `1/2/3/4 \| 6/5` | `5/2 \| 6` | `6/(5 \| 1/2/3/4)` |
| `Ctrl+w 2 x` | `1/5/3/4 \| 2/6` | `5/2 \| 6` | `6/(1/5/3/4 \| 2)` |
| `Ctrl+w r`, `R` | as `x`: there are two parts | as `x` | as `x` |

With three parts, the two rotations differ: in `1/2/3/4 | 5 | 6` with the focus on 6, `Ctrl+w r` gives `6 | 1/2/3/4 | 5` and `Ctrl+w R` gives `5 | 6 | 1/2/3/4`. With the focus on 2, they rotate the lists, since the nearest row or column counts.

The default layout, and four of these keys in SQL:

```
              Ctrl+w H             Ctrl+w J           Ctrl+w 2 J         Ctrl+w 2 x
┌───┬──────┐  ┌──────┬───┬──────┐  ┌───┬──────┐       ┌──────┬──────┐    ┌──────┬──────┐
│ 1 │ 5*   │  │      │ 1 │      │  │ 1 │      │       │ 1    │      │    │ 1    │ 2    │
├───┼──────┤  │      ├───┤      │  ├───┤      │       ├──────┤      │    ├──────┤      │
│ 2 │      │  │      │ 2 │      │  │ 2 │ 6    │       │ 2    │      │    │ 5*   ├──────┤
├───┤ 6    │  │ 5*   ├───┤ 6    │  ├───┤      │       ├──────┤ 6    │    │      │      │
│ 3 │      │  │      │ 3 │      │  │ 3 │      │       │ 5*   │      │    ├──────┤ 6    │
├───┤      │  │      ├───┤      │  ├───┤      │       ├──────┤      │    │ 3    │      │
│ 4 │      │  │      │ 4 │      │  │ 4 │      │       │ 3    │      │    ├──────┤      │
└───┴──────┘  └──────┴───┴──────┘  ├───┴──────┤       ├──────┤      │    │ 4    │      │
                                   │ 5*       │       │ 4    │      │    └──────┴──────┘
                                   └──────────┘       └──────┴──────┘
```

- The focus stays on the panel that moves. In vim it stays at the place, but here a panel is known by its number. So `Ctrl+w 3 x` pressed again takes the exchange back, and so does `Ctrl+w x` between two parts. `Ctrl+w R` takes `Ctrl+w r` back.
- A panel that moves in its own row or column keeps its size. Elsewhere, its size is automatic, also after an exchange: `(1/2:9/3/4):40 | 5:12/6` gives `(1/5/3/4):40 | 2/6` with `Ctrl+w 2 x` in SQL.
- Hidden panels stay where they are in the tree, and `x`, `r` and `R` pass over them. When a panel is alone on the screen in its row or column, these keys act on the row or column around: in `1/2/3/4 | -5/6`, `Ctrl+w x` in Results exchanges the two columns.
- A panel that the screen has no room for counts as shown. One that the focused panel goes next to, or is exchanged with, comes back on the screen, as "No room" says. `H`, `J`, `K` and `L` without a count bring none back.
- A report moves as Results does. SQL keeps its place in the tree, and is there when the report closes.
- These change nothing, and a message says why:

  | When | Message |
  | --- | --- |
  | the count is the panel itself | `Panel 5 is this one. Type the number of another panel.` |
  | the count is a hidden panel | `Panel 3 is hidden. g3 shows it again.` |
  | the count is SQL while a report is open | `The report hides panel 5. Close it to move a panel there.` |
  | the count is no panel | `There is no panel 7. Each panel has its number, 1 to 6, in its border.` |
  | no other panel is shown | `This is the only panel shown, so it cannot move. Show another one to move it.` |
  | the panel is zoomed | `A zoomed panel has all the room. Leave the zoom to move it.` |

- Without a count, a panel that is already on that side stays there, and nothing is said, as in vim.
- In the code, `src/ui/panel-sizes/move-panel.ts` has the keys, and `src/core/panel-layout-edit.ts` the changes of the tree: `withPanelAtEdge`, `withPanelBeside`, `withPanelsExchanged`, `withNextExchanged` and `withPartsRotated`.

### Zoom and reports

- `+` shows the panel with the focus alone on the whole screen, and pressed again puts the others back. It changes neither the layout nor a size.
- Opening a report replaces panels 5 and 6 with a dashboard, until it is closed. What was in these panels is then back. The dashboard is drawn in the place of 6, and 5 leaves the screen as a hidden panel does: next to 6, it gives its room to the dashboard, and elsewhere to its own neighbours. Its place does not change.
  - Its blocks follow the rows and widths of the file. On a narrow terminal, a row continues on the line below rather than having blocks that cannot be read. When the lines need more rows than there are, those around the block with the focus are shown, and the last row says how many blocks are above and below.
  - `z` shows the block with the focus alone, in all the room of the dashboard, and on the whole screen when the panel is zoomed with `+`. The two are independent. It is not written in the file.

### What is remembered

Once the keys changed the layout, `state/panels.json` has its line, with the sizes and the hidden panels: `{"layout":"(2/5):70 | 6"}`. A layout that is back to the one with the name counts as no change, and the file is then `{}`.

- `"name"` is the name of the layout, unless it is `default`: `{"name":"review","layout":"(2/5):70 | 6"}`. The line wins over that of `config.toml`, until `:layout reset` or the name of a layout. Without a change there is only the name, so an edit of `config.toml` is followed.
- A user who copies the line of `:layout` to `config.toml` has no change any more the next time, and that file is followed from then on.
- A name that no file has counts as `default`. It is kept until the user goes to another one, since another repository can have it.
- The two sizes of `v0.1.3` are still read when there is no `"layout"`: `"sidebarColumns"` for the lists and `"sqlRows"` for SQL, in the built-in layout. They are no longer written: such a file stays as it is until something changes.
- A wrong line counts as none, without a message: the program wrote this file, not the user. Any other field is ignored.
- `"sidebar"` has the numbers of the lists that `Ctrl+w s` shows again, while it hides some: `{"layout":"-2/5 | 6","sidebar":[2]}`. A number that is no hidden list is ignored.
- When the layout hides the panel that has the focus as PostuiSQL opens, the focus goes to the one shown that had it last, or else to the first in the order Profiles, Results, Schema, Changes, Queries & reports, SQL.

## Default keys

Digits are vim counts everywhere, so panels are not selected with bare digits. A count is typed before the keys or among them: `10 Ctrl+w >` and `Ctrl+w 10 >` are the same, and two counts multiply. A digit that a binding goes on with is a key, as in `g1`. Every binding is an action with an id and can be remapped in config.

| Context | Keys |
| --- | --- |
| Global | `Tab` / `Shift+Tab` cycle panels · `Ctrl+h/j/k/l` move between panels · `g1`…`g6` jump to a panel, and show it · `Ctrl+w` then `w/W/h/j/k/l` · `+` zoom · `Ctrl+w` then `+` `-` larger / smaller panel, `>` `<` wider / narrower, `=` reset the sizes, `c` hide the panel, `s` hide / show the lists, `Space` next named layout, `H` `J` `K` `L` put the panel at the far left / at the bottom / at the top / at the far right, or on that side of the panel of the count, `x` exchange it with the next one or with the panel of the count, `r` `R` rotate its row or column forward / back · `[` `]` results tabs · `gt` `gT` next / previous buffer, `3gt` the third one · `gs` `gS` next / previous connection, `2gs` the second one · `Ctrl+o` / `Ctrl+i` or `gi` back to the buffer or the rows shown before / forward again · `g<` last messages · `:` command line · `?` help · `q` quit · `Ctrl+c` cancel the running query · `Esc` dismiss an error |
| Command line | text, edited as in a shell · `Enter` run · `Tab` / `Shift+Tab` complete the name, then the next / previous one · `Up` / `Down` or `Ctrl+p` / `Ctrl+n` earlier / later commands · `Esc`, `Ctrl+c` or `Backspace` on an empty line leave |
| Dialogs | `Enter` accept · `Esc` or `Ctrl+c` cancel · confirm: `y` `n`, `Tab` other button, `j k` scroll · form: `Tab` / `Shift+Tab` fields, `h l` or `Space` change a choice, `Enter` starts a line in a text of several lines · select: the keys of lists |
| Lists | `j k` with counts · `gg` `G` · `Ctrl+d/u` · `/` `n` `N` · `Enter` or `l` open or unfold · `h` fold |
| Search in a list or in the loaded rows | text · `Enter` stay on the match · `Esc` or `Ctrl+c` go back and forget the search · `Ctrl+w` / `Ctrl+u` erase a word / everything |
| Grid | `h j k l` with counts · `gg` `G` `0` `$` · `Ctrl+d/u/f/b` · `Space` select · `V` visual rows · `Ctrl+a` select every loaded row, or none · `i` edit in the cell · `Enter` edit, over the panels when the value is long · `E` edit over the panels · `o` new row · `dd` delete · `y` copy the value, the selected rows, or that many rows with a count, `yy` the row · `p` paste rows as inserts · `u` / `Ctrl+r` undo / redo the queue · `s` sort · `f` filter by value · `F` filter builder · `X` clear filters · `/` find in loaded rows, `n` `N` next and previous match, `Esc` clear the highlights, then an error, the selection, or another message · `gd` follow foreign key · `gr` referencing rows · `K` cell detail · `<` `>` column width, `z=` reset them · `zc` `zo` hide / show columns · `R` re-run |
| Filter builder | `a` add a condition · `e` edit its operator and its value · `c` change its column · `dd` remove it, or as many as the count · `j k` with counts · `gg` `G` · `Enter` filter the rows · `Esc`, `q` or `Ctrl+c` close and change nothing |
| Cell being edited | text, edited as in a shell · `Enter` queue · `Tab` queue, then edit the next cell · `Ctrl+n` NULL · `Ctrl+d` default of the column · `Esc` or `Ctrl+c` cancel |
| Value over the panels | the keys of the editor · `:w` or `Ctrl+s` queue · `:q` cancel · `Ctrl+c` normal mode, then cancel · `Ctrl+e` open in `$EDITOR` |
| Suggestions in a cell | text goes on · `Ctrl+n` / `Ctrl+p` next / previous one · `Tab` put the highlighted one in the cell · `Enter` queue it · `Esc` close the list · without a highlighted one, `Tab`, `Enter` and `Esc` are those of the cell |
| Suggestions in a field of a form | text goes on · `Ctrl+n` / `Ctrl+p` next / previous one, or list them · `Tab` put the highlighted one in the field and go to the next field · `Enter` put it there and accept the form · `Esc` close the list · without a highlighted one, `Tab`, `Enter` and `Esc` are those of the form |
| Editor, normal | motions `h j k l w b e 0 ^ $ gg G { }`, `f t F T ; ,`, `/ n N`, all with counts · operators `d c y =` with motions and text objects, `dd cc yy ==` · text objects, also in visual mode: `i` or `a`, then `w W` word, `s` statement, `p` paragraph, `( ) b [ ] { } B < >` brackets, `' "` and the backtick quotes · `x r ~ J p P u Ctrl+r` · `i a I A o O` · `.` repeat the last change · `"` and a name: the register of the next command · `q` and a name: record a macro, until `q` · `@` and a name: play it, `@@` again · `m` and a letter: set a mark · `'` or the backtick and a letter: go to its line or to its exact place, also after an operator, and twice the same key: where the last jump was made · `v` `V` · `Ctrl+x Ctrl+e` / `Ctrl+y` scroll down / up a line · `Enter` run statement under cursor (or selection) · `Ctrl+e` open in `$EDITOR` |
| Editor, insert | text · `Ctrl+x Ctrl+e` / `Ctrl+y` scroll down / up a line · `Ctrl+Space` or `Ctrl+n` suggest names at the cursor · `Ctrl+r` and a name: insert a register · `Esc` normal mode |
| Suggestions in the editor | text goes on · `Ctrl+n` / `Ctrl+p` next / previous one · `Tab` or `Enter` accept · `Esc` close, and stay in insert mode |
| History | text to filter · `Enter` put the statement in the SQL panel · `Down` / `Up` or `Ctrl+n` / `Ctrl+p` · `Ctrl+d`, `PageDown` / `PageUp` · `Ctrl+w` / `Ctrl+u` erase a word / everything · `Ctrl+y` copy the statement · `Ctrl+x` delete it from the history · `Ctrl+l` delete the whole history of the profile, after a question · `Esc` or `Ctrl+c` close |
| Report | `h j k l` or arrows with counts: the block on that side · `Enter` open the query of the block in a new buffer, in place of the report · `z` show the block full screen · `r` refresh · `a` add a block, `e` edit it, `dd` remove it (asks first) · `H` `L` move the block in its row, `J` `K` between rows, `<` `>` change its width, all with counts · `Esc` dismiss an error, then close |
| Block of a report, full screen | `z` or `Esc` show all the blocks again, once `Esc` has dismissed an error · `n` / `p` next / previous block, with counts · `h j k l` or arrows scroll a table, with counts · `gg` `G` `0` `$` · `Ctrl+d/u/f/b` · `Enter` and `r` as among the blocks |
| Queries & reports | `Enter` open · `n` new snippet · `R` new report · `y` copy the SQL of a snippet · `r` rename · `dd` delete, after a question · `/` search. While the list has a search, `n` goes to the next match |
| Changes | `Enter` go to row · `a` review and apply · `x` drop one, or as many as the count · `D` discard all · `u` / `Ctrl+r` undo / redo |
| Review of the changes | `Enter` apply · the scrolling keys of the cell detail · `Esc` or `q` close · while it applies, `Esc` or `Ctrl+c` cancel · after a failure, `Enter` go to the change that failed, `a` apply again |
| Structure | the keys of lists · `Enter` on a foreign key open the other table, on a policy show all of it · `D` show the DDL, or the parts again · `y` copy the DDL · `R` read the structure again · in the DDL, `j k` with counts · `gg` `G` · `Ctrl+d/u/f/b` |
| Help | `j k` with counts · `gg` `G` · `Ctrl+d/u` · `/` search the keys, the descriptions, the ids and the commands: `Enter` keep what was found, `Esc` show everything again · `Esc`, `q` or `?` close |
| Cell detail | `j k` with counts · `gg` `G` · `Ctrl+d/u/f/b` · `y` copy the raw value · `Esc`, `q` or `K` close |
| Relations | `h j k l` go to the table on that side, with counts · `Enter` put it in the centre · `gd` open it · `]d` / `[d` raise / lower the depth · `[[` `]]` results tabs, since `[` and `]` start other keys here |
| Chart tab | `c` choose the type and the columns of the chart |
| Explain | the keys of lists · `Enter` all of the node · `y` copy the plan as JSON |
| Profiles | `Enter` connect, or go to the profile when it is open · `o` the same, and keep the connections that are open · `x` disconnect, or close that of the row once several are open · `n` new · `N` new, of another engine · `e` edit · `y` duplicate · `dd` delete · in the form, `Ctrl+t` test the connection. While the list has a search, `n` goes to the next match: `/` then `Esc` forgets the search |
| Schema | `Enter` open the table · `R` read the schemas and tables again · `.` show or hide the system schemas · the other keys of lists |
| Messages | `j k` with counts · `gg` `G` · `Ctrl+d/u/f/b` · `Esc` or `q` close |
| Review of a change of structure | `Enter` run, and the other keys of "Changing tables" |
| Theme picker | `j k` with counts, `gg` `G`, `Ctrl+d/u`: show the app in another theme · `Enter` keep it · `Esc`, `q` or `Ctrl+c` go back to the theme before |
| Commands | `:q` `:q!` `:w` (apply queue, or save snippet in a snippet buffer) `:run` `:format` `:report [name]` (without a name, choose one) `:where <cond>` `:explain [analyze]` `:export <fmt> [path]` `:import <path>` `:saveas <name>` `:history` `:params` `:db [name]` `:connect [name]` (without a name, choose an open one) `:sizes [kind]` `:roles` `:grants` `:ls` `:bd` `:new` `:theme [name]` (without a name, choose one) `:set <key> <value>` `:copy <format>` (`csv`, `json`, `sql` or `tsv`) `:registers` `:marks` `:messages` `:layout [name]` `:sidebar` `:help` |

Each table, snippet or scratch query that is opened is a buffer, with its own text, cursor, rows and results tab. Going back to one shows it as it was left.

- With several buffers, the title of the SQL panel lists them. `:ls` lists them with their SQL and goes to the one picked, `:new` opens an empty scratch query, and `:bd` closes the buffer.
- A table or a snippet that is already open is shown again with its result, not opened twice. A query always gets a buffer of its own.
- `:bd` asks to save or discard the changes of a snippet, and asks before the text typed in a table or a query is lost. It is refused while a report hides the buffer.
- `q` and `:q` ask one question when quitting would lose something, and quit at once otherwise. `:q!` never asks. In the editor, `q` records a macro: `:q` quits.
  - It names the snippets that are not saved, in any buffer: save them and quit, quit without saving, or stay. `Esc` stays, and so does `Enter` unless another answer is chosen.
  - It names the tables and the queries in which something was typed, by the same rule as `:bd`: their text is not kept for the next session, since only `:saveas` puts it in a file.
  - Queued changes and an open transaction are in the same question. Changes are never written without their review: with snippets too, the first answer saves these, then opens the review and does not quit. With queued changes alone, `Enter` opens the review.
  - A snippet that cannot be saved keeps the interface open. When another program changed its file, the question of `:w` comes first.
- A statement goes on when another buffer is shown, and its result goes to the buffer that ran it. That buffer cannot be closed meanwhile.
- `gd` on a cell with a foreign key shows the row it references, in the buffer of its table: `SELECT * FROM public.customers WHERE id = 17;`. `gr` lists the foreign keys that point to the row under the cursor, each with its number of rows, and shows those of the one that is picked.
  - Every column of a composite key is compared. The rows on the screen must have them all. When a column has several foreign keys, `gd` asks which one to follow.
  - A NULL, in any column of the key, leads nowhere, and the status line says so. `gd` follows the value that the cell shows, be it queued. `gr` uses the one of the server.
  - The filters and the sort of the other table are replaced, and `X` shows all of it. What was typed there is kept: the rows then get a buffer of their own.
  - `Ctrl+o` goes back to the same cell. When other rows of the same table took the place of the earlier ones, as from an order to its customer to the orders of that customer, the earlier ones are read again.
- `Ctrl+i` is `Tab` in a terminal without the keyboard protocol of kitty, where it goes to the next panel. `gi` goes forward in every terminal.
- Leaving a connection closes the tables. The one on the screen, and those whose text was changed, stay as scratch queries.

`Enter` in the editor runs the statement under the cursor, or the statements that are selected, and `:run` all those of the text. A statement commits by itself, unless the user opened a transaction with `BEGIN`.

- Several statements run in order and stop at the first error: those before it have run. The rows of the last one are shown, or a line for each statement when it gave none, such as `INSERT 0 1 · 5 ms`.
- `UPDATE` and `DELETE` without `WHERE`, `DROP` and `TRUNCATE` ask first, once for all the statements of a run. Other engines add their own risks: see "Dialect" in "Engines". A read-only profile does not ask, since the server refuses. A statement that commits the transaction that is open without being `COMMIT` asks too, on an engine that has such ones (`Dialect.commits`): MySQL and MariaDB do it for most DDL, and nothing before it can be undone.
- The cursor goes to the position the server gives for an error, unless the text was edited meanwhile. An error leaves the rows of the statement before, and is written above them until `Esc` dismisses it. An open transaction and what the server said (`RAISE NOTICE`) are written there too.
- `Ctrl+c` cancels the statement and those that wait after it. In an open transaction, a query that is read in windows is only given up: the server ends it before it takes another statement.
- While a report is open, `:run` is refused: the statement it would run is hidden.
- `R` in the Results panel runs the statement of these rows again, whatever the SQL panel has now. Its parameters keep their values, without a form. The cursor, the widths and the hidden columns stay. It asks first when the statement writes, since it would do so a second time.
- Opening a table runs its statement and puts the focus on the rows. One that is already open is shown with the rows it has: `R` reads them again. What was typed in its buffer is never run by opening it. Filters and sorts added from the grid or with `:where` do not count as typed, there and when a buffer is closed.
- `s`, `f`, `F`, `X` and `:where` change the statement of the rows in the SQL panel, as one undo step, and run it. The cursor stays on its column, and parameters keep their values. Undo only changes the text: `Enter` runs it.
  - `s` sorts by the column under the cursor: ascending, descending, then no longer. The columns that already sort the rows stay more important. A type without an order, such as `json`, is refused.
  - `f` adds `column = value`, or `IS NULL`. A type without a usable `=`, such as `json` or `point`, is compared as text. On a cell with a queued value, it takes the one that the server sent.
  - `F` lists the conditions of the statement, whoever wrote them, to add, change and remove some. All of them have to be true. `Enter` writes them as one change. The text of those that did not change stays as it is.
    - The operators are those that the type of the column has: `LIKE` and `ILIKE` are only for text, a boolean is equal or not, and `json` can only be NULL or not.
    - A value is checked against the type before anything is written. `IN` takes values separated by commas, and one that has a comma or a quote goes between double quotes. An empty value is refused, except for text.
    - A condition that is not `column operator value`, such as `a = 1 OR b = 2`, is edited as SQL.
    - The columns are those of the rows, without those that share a name.
  - `X` gives back the statement there was before these keys and `:where` changed it. Pressed again, or when they did not change it, it removes the conditions and the sort that the user typed, where they can be edited in place.
  - They are refused when the SQL panel no longer has the statement of the rows. `:where` then filters the statement under the cursor.
- The first line of the Results tab shows the conditions and the sort of the statement that gave the rows, whoever wrote them: `status = 'paid'`, `total ▼`. It is left out when the panel is too short. The header marks the sorted columns too.
- While a statement runs, the connection cannot be closed or replaced. Leaving the connection or PostuiSQL with an open transaction asks first, since that rolls it back.

`:history` lists what was run on the profile, each statement once, the newest first, and filters it as you type. `Enter` opens the statement as a new scratch query, and does not run it.

- Every statement that was sent from the SQL panel is recorded with its time, duration and outcome, those that failed or were cancelled and those of a read-only profile included. Nothing is recorded on a connection from a URL, which has no profile.
- The statement of a table that is opened is recorded too, and one that `R` runs again. The rows read while scrolling and their count are not, nor the blocks of a report.
- A statement is recorded with the names of its parameters, as `:since`, and never with their values. An error that quotes one of the values is recorded without its message.
- The history of each profile keeps its last 1,000 statements, and one million characters. The size is checked now and then, so a file can be a little longer. A statement of more than 100,000 characters is not recorded.
- `Ctrl+y` copies the statement as it was written. `Ctrl+x` deletes it from the file, every run of it, without a question. `Ctrl+l` asks, then deletes everything that the profile has, also what the filter hides; the question answered by no shows the history again as it was. What another PostuiSQL records afterwards is kept.
- A statement that seems to hold a password, as `ALTER ROLE ada PASSWORD '...'` does, is not recorded. A password that nothing names, as in `VALUES ('...')`, cannot be recognised.

`:explain` shows the plan of the statement under the cursor, or of the one that is selected, in the Explain tab of its buffer. It works from any panel and leaves the focus where it is. As when a statement runs, it refuses while a report hides the SQL panel.

- `:explain analyze` runs the statement to measure it, always inside a transaction that is rolled back, or back to a savepoint when the user has a transaction open. It therefore asks nothing, even for a `DELETE` without `WHERE`. What PostgreSQL never rolls back, such as the values taken from a sequence, stays.
- The values of the `:name` parameters are asked for as when the statement runs, and the plan is the one for these values.
- An engine that cannot measure a statement does not offer it: the help, the command line and the empty tab leave `analyze` out. Typed all the same, it says why before it asks for anything.
- On a read-only profile, a statement that writes is not measured. Without `analyze` it can be planned where the server accepts it, as PostgreSQL does.
- Each node has a bar: its own time, then the time of those below it. Without `analyze`, it is the cost. The heading has a legend, `█ own ░ below`, in the colours of the bars. It is beside them, since it would look like one more bar above them, and is left out when there is no room for all of it. `*` marks the node with the most time of its own, and `!` those whose rows the planner missed by more than a factor of 10. The border says it in words for the node under the cursor.
- The total is the time of the top node. The details of that node also have the times of planning and execution, triggers included.

`gg=G` and `:format` format the whole text. `=` with a motion or a selection formats those lines, and `==` the whole statement under the cursor, or the statements of several lines with a count. The cursor goes to the first formatted line, and one `u` undoes it all. The editor gutter shows the absolute number on the cursor line and relative numbers elsewhere.

## Files

Two scopes with the same layout. The repository scope is the nearest `.postuisql/` directory above the working directory; it is meant to be committed. When there is none, it is `.postuisql/` in the working directory, created by the first save. The home directory only has a user scope. The user scope is `~/.postuisql/` (`%USERPROFILE%\.postuisql` on Windows). On a name clash the repository copy wins. Creating a profile, snippet or report asks which scope to save in.

```
.postuisql/
  profiles.toml        # no passwords, ever
  config.toml          # [ui] [theme] [keys] [editor] [grid] [layout]
  queries/**/*.sql     # snippets
  reports/*.toml       # dashboards
~/.postuisql/state/    # history, last session (user scope only)
  history/*.jsonl      # one file for each profile, one JSON object for each statement
  panels.json          # the layout of the panels, as the user changed it
```

`state/session.json` holds the last profile that was connected to and the table that was open. The table is opened again when that profile is the next one connected to, if it still exists and the SQL panel is empty. Its rows are read too, and the focus stays where it is. A repository profile is remembered with the path of its `.postuisql`. A connection from a URL changes nothing in this file, nor does a table of another database that `:db` went to. A missing or damaged file counts as no last session.

`state/panels.json` holds the layout of the panels, whatever the connection is: "What is remembered" says what it has. It is written when the interface closes, if the layout changed, and read when it opens. A missing or damaged file counts as a layout that nobody changed.

```toml
# profiles.toml
[profiles.shop-local]
host = "localhost"
port = 5432
database = "shop"
user = "postgres"
sslmode = "prefer"
read_only = false
```

- `host`, `database` and `user` are required. `port` defaults to 5432, `sslmode` to `prefer` and `read_only` to `false`. `sslrootcert` is optional: `system`, or a path that starts from the `.postuisql/` directory when it is relative. Only a profile without it takes `PGSSLROOTCERT`. `channel_binding` is optional too, for PostgreSQL only: it is written when it was chosen, and only a profile without it takes `PGCHANNELBINDING`. `ssh` is optional, for the engines that have servers: see "SSH tunnels".
- A profile with an unknown key, a wrong value or a `password` is refused with the file, line and key; the other profiles still load. A typo in `read_only` must not open a writable connection.
- A user profile is not used in place of a refused repository profile of the same name.
- A profile name cannot contain a slash, which would make the names of keychain entries ambiguous.
- A name that is taken in the same scope is refused, also when the profile that has it is refused for a mistake. A name of the other scope can be used after a warning.
- A pasted `postgres://` URL fills the form of a profile. So does one that is typed as its name, as when the terminal does not mark a paste, once the user leaves the field, accepts the form or tests the connection. Accepting it then only fills the form. What it leaves out gets the default of libpq, except the user. Its password only goes to the offer to save it in the keychain. What a profile cannot keep, such as `connect_timeout`, is named and left out.

```toml
# config.toml, with the defaults
[ui]
mouse = true
theme = "onedark_deep"
glyphs = "unicode"         # or "ascii"
null_text = "NULL"

[theme]                    # colours of single theme tokens, over those of ui.theme
# muted = "#808080"        # or a number from 0 to 255, default, or a name such as bright-red

[keys]                     # action id = keys, a list of them, or [] to unbind
# grid.delete-row = "x"

[keys."component:grid"]    # only in one context: global, panel:<name> or component:<name>
# grid.copy = ["y", "ctrl+c"]

[editor]
# command = "code --wait"  # user scope only; without it, $VISUAL, $EDITOR, then vi
auto_pairs = true          # close the brackets and the quotes that are typed

[grid]
window_size = 200          # rows read at a time

[layout]                   # names of layouts: "Named layouts" says how
default = "1/2/3/4 | 5/6"
# focus = "5 | 6"
```

Keys given to an action replace its default ones, in the same modes. Within one context, keys that are those of another action, or the start of them, are a conflict: the line is ignored as a whole and the action keeps its other keys. To take the keys of an action, unbind it or give it others. `docs/keys.md` lists the actions and their default keys.

Repository settings replace the user's key by key. The one exception is `editor.command`, which a repository cannot set, so that a cloned repository cannot choose a program to run. A mistake in `config.toml` is reported as a warning naming the file and the key, and the line too in `[layout]`, and never prevents start-up. The status line gives the number of mistakes; the messages are written to stderr before the interface opens, so they are in the terminal once it closes.

- `--theme` wins over `ui.theme`. The colours of `[theme]` stay with any built-in theme, whether it comes from the file, `--theme` or `:theme`. A wrong colour leaves the one of the built-in theme.
- `:theme <name>` and `:set <key> <value>` change the settings until the app closes, and no file. The keys of `:set` are those of the file, such as `ui.null_text` or `theme.muted`; `:set <key>` shows the value. `[keys]` and `[layout]` cannot be changed this way.
- `docs/config.md` lists the settings, the theme tokens and their defaults, and says how to write `[layout]`. It is generated from the definitions, and a test checks that it is up to date.

```sql
-- queries/revenue-by-month.sql
-- @title Revenue by month
-- @description Paid and shipped orders
-- @param since date = 2026-01-01
-- @chart bar x=month y=revenue
SELECT to_char(created_at, 'Mon') AS month, sum(total) AS revenue
FROM public.orders
WHERE created_at >= :since
GROUP BY 1;
```

Named parameters use `:name`, as in `psql`. They are always sent as bound parameters, never spliced into the text.

In the interface, running statements with parameters first opens a form, once for the whole run, with one field for each name. It comes before the question about what can lose data, and cancelling it runs nothing.

- The `-- @param` lines at the top of the SQL panel count for all its statements. A field starts with the last value used, or else with the default. Declaring a parameter in another way, such as with a new default, forgets its last value. Values are kept until PostuiSQL closes, never on the disk.
- A value is checked against its declared type before anything is sent; an enum or a boolean is chosen from a list. A type that PostuiSQL does not know is left to the server. The type is only a check: as in the CLI, the server decides the type of a parameter from the statement, so write `:since::date` where it cannot.
- An empty field is refused, unless the parameter is declared as text or with an empty default (`-- @param note =`). A value is always text: it cannot be NULL.
- `:params` opens the form again and runs the same statements. When the text has changed, or when the cursor is on another statement with parameters, it is about the statement under the cursor.
- `$1` is refused, since nothing names it.

The `-- @` lines are read above the first statement. All are optional:

- `-- @title <text>` and `-- @description <text>`.
- `-- @param <name> [type] [= default]`, one line for each parameter. The default is plain text, without quotes.
- `-- @chart <type> x=<column> y=<column>[,<column>] [series=<column>] [decimals=<0 to 9>]`, with the types of reports. `value` and `hbar-stacked` can do without `x`, and `table` needs no column. A column name with spaces, commas, quotes or equals signs goes between double quotes, doubled inside: `y="Total, net"`.

A wrong line is reported with its number and ignored; the snippet can still be used. Changing the metadata rewrites only the lines concerned. A snippet is named by its path below `queries/` without `.sql` (`sales/revenue`). Hidden files, and folders without snippets, are not shown.

The Queries & reports panel lists the files of each scope: the folders, the snippets (`◇`), then the reports (`▦`). When both scopes have a name, only the one of the repository is listed, with the note `+yours`, as in the CLI. The one of the user comes back when the other is renamed or deleted.

- `:w` saves the snippet on the screen. It reviews the queued changes when there is no snippet, or when the text of the snippet is already saved. The header is a part of the text, so it is saved as it is written. The file keeps its line breaks, and the mark that some Windows editors write first.
- A file that is written ends with one line break, so that a repository does not complain about it: snippets, reports, profiles and exports. The editor does not show it as an empty line, and empty lines typed at the end are not saved. A file whose text did not change keeps its bytes.
- `:saveas <name>` saves any text of the SQL panel, and asks for the scope. The buffer becomes that snippet. It asks before it replaces a file, and refuses the name of a snippet that is open in another buffer.
- A file that another program changed is read again within two seconds, as one undo step, when its buffer has no change of its own. Otherwise `:w` asks: replace the file, read it, or do nothing.
- Renaming a snippet, or deleting it, follows in its buffer. The text of a deleted one stays open as a scratch query. Reports that use the old name are not changed: a message names them.
- `y` copies the text of a snippet, its header included, as its file is: what is typed in its buffer and not saved is not in it, and the message says so. A report has no SQL to copy.
- The question of `dd` names the file and its scope: `The file queries/sales/revenue.sql will be deleted from the repository`.
- These keys work on a read-only profile too, as those of the history: they change files, not the database.
- `r` and `dd` work on reports too, but not on the one that is open. A folder is only a part of the names of its snippets, and cannot be renamed.

```toml
# reports/sales-dashboard.toml
title = "Sales dashboard"
refresh = "60s"            # optional

[params]                   # optional: values for the :name parameters of the blocks
since = "2026-01-01"

[[blocks]]
title = "Revenue by month"
query = "queries/revenue-by-month.sql"   # or: sql = "SELECT ..."
type = "bar"               # bar | stacked-bar | hbar-stacked | line | area | value | table
x = "month"
y = ["revenue"]
row = 1
width = 2
```

A report is named by its file without `.toml`. Files in sub-folders of `reports/` are not read.

- `title` is optional: a report without one is called by its name.
- `refresh` goes from `"1s"` to `"24h"`, in seconds, minutes or hours.
- `[params]` holds text, numbers or booleans. Put a number between quotes to keep it exactly as written.
- A block has either `query`, the path of a snippet from `.postuisql` (looked up in both scopes, the repository first), or `sql`. It needs a `type`, and the same columns as a `-- @chart` line of that type. `series` and `decimals` are optional, and `y` can be a single name.
- Blocks with the same `row` stand side by side in the order of the file, and share its width in proportion to their `width`. Both are whole numbers and are 1 when missing. A row number that no block has takes no space.

A block whose source, type or columns are wrong is reported and left out. Any other mistake is reported and ignored. A block whose snippet does not exist is reported and stays in its place. Saving a report rewrites only what changed: comments, unknown keys and blocks with a mistake stay in the file.

In the interface, a report runs when it is opened, then on `r` and every `refresh`:

- Its parameters are asked once, with the values of `[params]`, or else the defaults of the snippets. The answers are kept until it is closed, and sent as bound parameters.
- The queries run one after another on the active connection, each in its own read-only transaction. One that fails shows its error in its block, and the others go on. The first 10,000 rows of each are read.
- `Ctrl+c` cancels the query that runs and those that wait. What the blocks showed stays, and so does the time of the last refresh in the border.
- A refresh does not run inside a transaction of the user: `r` says so, and an automatic one waits for the next time.
- Another connection runs the report again. Without a connection, the report waits for one.

A block that is shown alone is drawn again for its size: a chart has room for more labels, and a table for more rows and columns.

- Its title takes the place of that of the report in the border, and the footer says which block it is: `block 2 of 4`. `n` and `p` follow the rows of the file, each from left to right.
- A table scrolls through all the rows that were read, by rows and by columns, and its last line says what is in view: `rows 21-40 of 1,204 · columns 2-6 of 9`. A refresh keeps the place. Another block starts from its first row.
- On a chart, a number or an error, the keys that scroll do nothing, rather than going to another block: the same key never does two things.
- The keys that change the blocks do not work there.

A report is also made and changed in the interface. `R` asks for its name and its scope, and opens it without blocks. Each change is written in the file before it is shown:

- `a` picks a snippet, or SQL of its own, then asks for the title and the chart: a snippet brings those of its header. The block gets a row of its own below the others, and only its query runs.
- `e` changes a block in its place. A block with a snippet can take another one. A new title alone does not run the query again.
- `J` takes a block out of its row, to a row of its own below. Pressed again, it adds it at the end of the next row. `K` does the same upwards. The rows are then numbered again from 1, and the blocks are in the order of the rows in the file.
- `<` and `>` change the `width` by one, from 1 to 100. A block alone in its row keeps all of it.
- A parameter that is new to the report is asked for. Its value goes in `[params]`, unless it is the default of the snippet.
- A block that moves takes its comments and its unknown keys with it.
- When the blocks or the parameters of the file are no longer those that were opened, nothing is written and a message says to open the report again. A change of the title or of `refresh` meanwhile is kept.

There is no pie chart: `hbar-stacked` (one horizontal stacked bar with percentages) replaces it.

How rows become a chart:

- Each row is a category, and each `y` column a series. With `series`, the values of that column are the series, and rows with the same `x` make one category. Numbers that fall in the same place are added.
- NULL, `NaN` and infinite values are not drawn.
- The parts of `hbar-stacked` are the rows when `x` is given with a single `y`; otherwise they are the totals of the series. A negative part is refused with a message.
- A theme has six colours for series. The stacked types keep the six largest series and add the others up as `Other`; the other types start again from the first colour.
- `value` shows the total of the first `y` column over all the rows. A second `y` column is what it is compared with: the difference, its share of the other number, and an arrow. A decrease has a minus sign and the colour of errors, an increase a plus sign and the colour of success. The number is never cut.
- `table` shows the first rows, and a last line counts the others: `+12 more`. It has the columns of `x`, `series` and `y`, or all of them when none is given. Numbers are on the right, and recognised by the type of their column. A `y` column that only holds numbers counts as one too.
- Both write numbers with thousands separators and `decimals` decimals. Without it, they have the decimals the server wrote, two at most. In a table, columns of whole numbers have none. The other types do not use `decimals`.
- `line` and `area` go through the numbers of each series, and stop where one is missing. The series of an `area` are not added up: each has its own fill down to zero, the lowest one in front.
- When every `x` of a `line` or an `area` is a date or a timestamp, the points are in the order of time and as far apart as in time, with round dates under them. The hours are those of the rows: a time zone changes nothing. With any other `x`, NULL included, the points are at the same distance, in the order of the rows.
- When there are more categories than columns, `line` and `area` still draw them all. In the other types, the first ones are drawn and a line says how many: `60 of 1,500 shown`. As the area gets smaller, a chart writes fewer labels, then leaves out its axis, then says `too small`.

The Chart tab draws the last result as the `-- @chart` line of the SQL panel says. That line is the only place where the chart is: typing it there changes the chart too, for a snippet or for any other text.

- Opening a snippet that has a chart runs it and shows the Chart tab. When its text does more than read, it is opened and not run.
- `c` opens a form with the type, the `x` column, the `y` columns and the series column. The `y` columns are written as on the line: `revenue, "Total, net"`. It refuses one that does not hold numbers, except for a `table`. `decimals` has no field and stays as it was.
- The form changes the line in the SQL panel, as one undo step. When a snippet is open, it also saves the line in its file, and nothing else of what was typed. The chart of any other text is not in a file.
- A chart is made of the first 5,000 rows, and the border of the panel says so when there are more. The rows are read when the tab is shown, once for each run. `R` runs the statement again there too, and draws the new rows.
- Without a chart, with a wrong line, or with columns that the result does not have, the tab says what to write.

## CLI

```
postuisql [profile | url | file]          open the UI
postuisql --demo                          open the UI on sample data in memory, with your settings
postuisql ... --theme <name>              open the UI in this theme, not in the one of config.toml
postuisql profiles list | show <name>
postuisql schema list <profile> [--schema <s>]
postuisql schema show <profile> <[schema.]table>
postuisql schema sizes <profile> [--of tables|indexes|databases]
postuisql query <profile> [sql] [--file <path> | -] [--param k=v]... [--limit n] [--write] [--summary]
postuisql snippets list | show <name> | run <name> --profile <p> [--param k=v]...
postuisql reports  list | show <name> | run <name> --profile <p>
postuisql commands                        list every command
postuisql agent-guide                     print the guide for agents and scripts
postuisql --version
```

- Without an argument, the UI opens on the Profiles panel, not connected, with the cursor on the last profile used. On a profile or a URL, it connects at once and opens on the Schema panel.
  - A profile that does not exist, or a URL that cannot be used, is a usage error (`2`) before the UI opens. A connection that fails is a dialog in the UI, which then goes to the profiles.
  - A URL starts with the scheme of its engine: `postgres://` or `postgresql://`, `mysql://`, `mariadb://`, or `sqlite:` before the path of a file. The `PG*` variables complete one of PostgreSQL. It is not saved as a profile, and is named `host/database`, which no profile can be called.
  - The password of a URL stays in memory: it is never written to a file, offered to the keychain or shown. The shell can still keep the command line in its history, and other users can see it in the list of processes: `PGPASSWORD` and pgpass avoid both.
- Without an argument, the connection of `DATABASE_URL` is offered as a temporary profile, the last row of the Profiles panel. The variable of the environment goes first, then the one of the nearest `.env` file that has it, from the working directory (or `--project-dir`) up to the root of the repository or the home directory, both included.
  - What the user chose goes before it. With a profile or a URL on the command line, neither the variable nor a `.env` is read. The cursor starts on the last profile used, and on the temporary one only when there is none to go back to. It is never connected to without `Enter`.
  - It is named after its source: `DATABASE_URL`, `.env` or `../.env`. Once open, it is a connection from a URL: named `host/database`, with nothing kept about it, neither history nor last session.
  - It is saved only when the user duplicates it, which opens the form of a new profile without the password. It cannot be edited or deleted.
  - A `.env` is read for this variable only: `KEY=value`, single or double quotes, `export` and comments. Another variable in the value (`${HOST}`) is not replaced. A wrong line, a file that cannot be read or a URL with a mistake is a message without the value, and the search ends there. The URL of another database system counts as none, without a message.
- Every command takes `--format table|json|csv`, `--no-color`, `--project-dir <path>`, `--help`.
- Help is generated from the command definitions in `src/cli/commands/`. It documents the keys of the JSON output: keys may be added, never renamed or removed.
- `agent-guide` prints one Markdown text: concepts, safety rules, output, exit codes, and every command with its arguments, flags, keys and examples. `docs/cli.md` is the same text.
  - `src/cli/guide.ts` writes it from the command definitions. It stays under 400 lines, so that an agent can read all of it.
  - A command with `brief: true` has one line there: its usage and the names of its keys. Its `--help` has the rest. It keeps the guide short when a command is added, and no command of `v0.1.0` can become one.
  - An example is a command line with its answer. `test/agent-guide.int.test.ts` reads them in the printed guide, saves the files that it shows, and runs them on the seed. Only durations can differ. It takes those of a brief command from its definition.
  - `--format json` and `csv` give the text in one row, under `guide`.
- A first word that is not a command is a profile or a URL. When it is nearly a command name it is refused with a suggestion; `postuisql -- <profile>` opens it anyway. After `--` nothing is read as a flag or a command.
- JSON and CSV come from the writers of `src/io/`, so the CLI and exports share their conventions. JSON is an array with one object per row. A repeated column name gets a suffix (`id`, `id_2`). In CSV, NULL is an empty field and empty text is `""`. In a table, NULL is `NULL` and control characters are shown as escapes.
- Tables are cut to the terminal width only when stdout is a terminal. Column widths come from the first 500 rows, so any result streams in bounded memory.
- `query` runs in a read-only transaction unless `--write` is given; `--write` is refused on a read-only profile.
  - It runs one statement. Several, or a parameter without a value, are a usage error (`2`), and so is a value that is not of the type of its parameter. Transaction commands are refused (`4`).
  - A write without `--write` ends with `4`, whether the text shows it or only the server finds it, as for `SELECT nextval('s')`.
  - With `--write` the statement is not in a transaction of ours, so `VACUUM` works. It is committed when it is over, even when the reader of stdout left before: the exit code is then `0`, and a write must not be undone in silence.
  - `--limit` stops reading and leaves the SQL as it is. An `INSERT ... RETURNING` still writes all its rows. Without `ORDER BY`, a table is read from its start.
  - Rows are read in pages of about 1 MB. When an error comes after the first rows, stdout holds a part of the result: only the exit code tells that it is not complete.
  - When stdout is a terminal, the last line of stderr gives the count and the time: `3 rows in 12 ms`, `UPDATE: 5 rows in 4 ms`. In a pipe or a file, a command that worked does not write it: the data is the whole answer. This holds for `snippets run` and `reports run` too. `query --summary` always writes it, for a script that needs the count of a write.
  - Only `--limit` leaves rows out. That line says so. In a pipe or a file nothing else does, as the user chose the limit.
  - An error of the server gives its message, then lines such as `code: 42P01`, `position: 15 (line 1, column 15)` and `hint: ...`. The position is that in the SQL as it was written.
  - A statement that returns no rows prints `[]` in JSON, and nothing in the other formats.
  - A file and stdin must be UTF-8. The value of a parameter is always text: it cannot be NULL.
- `snippets` and `reports` take the names of the files, the repository first: a copy of the user with the same name is not listed. An unknown name is a usage error (`2`). `list` tells every mistake of the files on stderr, the others only those of the files they use.
  - `snippets show` prints the text of the file. JSON and CSV have its fields, and the text in `sql`.
  - `snippets run` works as `query`, but can only read. `--param` comes before the default of the `-- @param` line.
  - `reports run` runs the blocks one by one, each in its own read-only transaction. A parameter has the value of `[params]`, or else the default of the snippet.
  - It prints a title and a table per block. JSON has one object per block, with its `rows` and its `error`, null when it worked. CSV has one line per value: `block`, `title`, `row`, `column`, `value`.
  - A block that fails is marked and the others still run; the exit code is then `1`, whatever the cause. The rows read before the error stay in the output. Stderr has the whole error and, when stdout is a terminal, a line per block with its count and time.
  - A block left out because of a mistake in the file is only a warning.
- `schema show` gives one row, whose `columns`, keys, `foreign_keys`, `referenced_by`, `indexes` and `policies` are JSON lists, and `row_security` a JSON object. As a table, it is laid out in sections instead. Without a schema, a table is found through the search path, as in a query.
- `schema list` leaves out the schemas of PostgreSQL, unless `--schema` names one.
- `schema sizes` has the same keys for every engine and for the three values of `--of`: "On the command line" of "Admin screens" has them.
- A command that takes a `<profile>` takes the name of a saved one, not a URL. It looks for the password in the keychain, in `PGPASSWORD`, then in the pgpass file, and never asks for it. Mistakes in `profiles.toml` are warnings on stderr.
- A profile, a schema or a table that does not exist is a usage error (`2`) that names what exists. Whatever prevents connecting ends with `3`, a database that does not exist included. A profile that its engine could not keep read-only is refused (`4`).
- Never prompts, and does not open the UI, unless stdin and stdout are both terminals. The UI does not open with `TERM=dumb` either.
- Exit codes: `0` ok, `1` query or runtime error, `2` usage, `3` connection or authentication, `4` refused.
- Data goes to stdout; notices and errors go to stderr, and so does the timing when stdout is a terminal.

## Architecture

TypeScript, run directly by Node 24 during development and compiled to one native executable with scriptc (`npm run build`, which calls scriptc directly because `tui build` cannot forbid Node islands). The UI uses the `tui` library: plain state plus a `view` function that draws the whole screen.

```
src/
  main.ts        argv dispatch: CLI command or UI
  services.ts    creates the real services, for main.ts
  core/          contracts shared by every module, in-memory fakes, and what every client of a server needs
  pg/            our own PostgreSQL wire-protocol client
  db/            what engines share: cache of the catalog, editability, change sets, import, relations
  sql/           tokenizer, statements, formatter, rewriter, completion
  config/        paths, TOML, profiles, secrets, settings, snippets, reports, what backups share
  io/            CSV, JSON and SQL serializers
  engines/       what differs from one database system to another: see "Engines"
  ssh/           tunnels to a server, through the ssh program: see "SSH tunnels"
  generated/     registries, written by scripts/generate.ts and not tracked
  ui/            app shell, keymap, theme, components, editor, grid, queue, charts, panels
  cli/           argument parsing and commands
assets/logo/     the logo, its exports, and how to make them again
npm/             command and README of the npm package
scripts/         build, smoke test, packaging, benchmark and guards of the native executable, limits of a shared machine
seed/            SQL for the development database
test/            helpers and end-to-end scenarios
usage/           what runs most in the app, recorded for scriptc: see "The usage profile"
```

Dependency direction: `core` imports nothing of ours. `sql` and `io` import `core`. `db` imports `core` and `sql`. `config` imports `core`, `sql` to find where a comment in the header of a snippet ends, and `src/ssh/server.ts` to check the SSH server of a profile. `pg` imports `core`, `sql` to guard read-only sessions, and the dialect of `src/engines/postgresql`, whose client it is. An engine of `engines` imports those, and nothing else below imports an engine: functions receive theirs, or its dialect, as an argument. `createConfigService` receives all of them, for the profiles. `ui` and `cli` find the engine of a connection with `src/engines/index.ts`, and import everything else through the `Services` interface defined in `core`, so UI code is tested on fakes without a database. `src/core/layering.test.ts` checks the imports of `core`, and `test/boundary.test.ts` that `ui`, `cli`, `sql`, `db` and `io` import neither `pg` nor the files of an engine.

Contracts that every module relies on (`src/core/index.ts`):

- A value is the text the server sends, or null: `t` for true, all the digits of a bigint, `{a,b}` for an array. Codecs turn it into something to draw; the change queue compares and writes the text.
- The codecs of PostgreSQL are in `src/pg/types/`, found by type OID in a registry that each connection owns, because the OIDs of user types differ between databases. The interface asks the `TypeRegistry` of its engine, which `typesOf(connection)` of `src/engines/index.ts` gives, for a codec and for all that depends on a type: the operators of a filter, whether it sorts, the labels of an enum, how a table block or an export writes it, its name. The writers of `src/io` compare no type number either: a `Column` says what its values become, which `resultColumns` asks the registry once per column, and the CLI makes its own columns with `ownColumn`. `insertWriter` receives the dialect of the table. Typed text is checked before it is sent. Dates are only read as year-month-day, since `01/02/2026` means two days depending on a server setting. What needs the table or the server version (length, precision, constraints) is left to the server.
- Once logged in, a connection sets `DateStyle` to ISO (the order of day and month stays the one of the server), `IntervalStyle` to postgres, `bytea_output` to hex and `synchronize_seqscans` to off, and reads the enums, domains and other types of the database into `Connection.types`. `Engine.types` takes them. These settings are not sent as start-up parameters, which poolers such as PgBouncer can refuse.
- `Connection.execute` binds values with the extended protocol. The server tells the type of each parameter, and the codec of that type checks and rewrites the value before the statement runs; a wrong value is a `RefusedError` that names it (`$2: ...`). Enum labels are left to the server.
- A connection runs one statement at a time and later calls wait for their turn. Anything that waits for the server takes an `AbortSignal`, and `isCancelled` recognises the error of a cancelled request.
- A statement is cancelled through a second connection, encrypted like the first, by `cancel()`, a signal or `timeoutMs`. It is asked again until the statement ends, since the server ignores a cancellation between two messages. When it cannot be delivered, the call rejects and the connection stays busy until the statement ends. The next statement waits for a cancellation on its way, even one we gave up on, so it never receives it. Only the server closing that second connection, or the end of the session, says that it can no longer arrive.
- `openConnection` of `src/pg` takes `statementTimeoutMs`, which sets `statement_timeout` on the server.
- A read-only connection cannot write, whatever is typed. The setting it starts with is not enough: `set_config` changes it, and so does a `DO` block, which can then commit and write.
  - Every statement therefore runs inside `BEGIN READ ONLY`, which costs two more round trips, and the transactions of the user are opened with `READ ONLY`. The server refuses a write with `25006`, and a `DO` that tries to leave or to lift the transaction with `2D000` or `25001`.
  - Statements are sent one by one with the extended protocol, which takes only one: SQL that we would split wrongly is refused and never runs unchecked.
  - Statements that would lift it (`SET` or `RESET` of the read-only settings, `READ WRITE` transactions, `SET SESSION CHARACTERISTICS`), change the role or use two-phase commit are a `RefusedError`, and nothing of the text they are in runs.
  - `COPY ... TO` a file or a program of the server is a `RefusedError` too: PostgreSQL does not count it as a write. It goes through inside a function or a `DO` block, whose text we do not read.
  - What cannot run in a transaction, such as `VACUUM` or `ALTER SYSTEM`, is refused by the server. What else PostgreSQL does not count as a write stays possible to a role that has the right: `ANALYZE`, `REINDEX`, `NOTIFY`, functions such as `dblink_exec` or `pg_terminate_backend`.
- `Connection.transaction(run, { readOnly })` commits when `run` returns, and rolls back when it throws or when a statement failed. Other calls on the connection wait meanwhile, so `run` only uses the `Transaction` it receives. There are no savepoints: transactions do not nest, and transaction commands are refused inside.
- A connection that dropped is not `closed`: the next call connects again, once, with the same options. A statement that was sent is never sent again, since it may have run. When the drop happened between two statements of a transaction opened with `BEGIN`, the next call only reports it. What the user had set for the session is lost, and `warnings` says so. The password stays in memory for this, as a `Secret`.
- `Connection.openPortal` reads rows in pages and keeps the connection until the portal is done or closed. Outside of a transaction block the statement is committed at that moment. The `statement_timeout` of the server counts from the opening to the last page, the time between the pages included. Notices go to the `onNotice` option as they come: a portal keeps none. The command tag is known once the portal is done, and counts the rows of all the pages.
- `Connection.copyOut` and `Connection.copyIn` run `COPY ... TO STDOUT` and `COPY ... FROM STDIN`, in the text and CSV formats. They are optional: only the client of PostgreSQL has them (`src/pg/copy-out.ts`, `src/pg/copy-in.ts`), and a `Transaction` of it too.
  - The data is bytes in pieces, never a whole table. `copyOut` gives an async sequence, and stops reading the socket when 256 kB wait for the caller, so that the server waits too. `copyIn` takes one, and asks for the next piece once the last one is on its way. A copy of a million rows out and in again takes about 15 MB more.
  - Each copy keeps the connection until its end, and is one request: a signal, `timeoutMs` and `cancel()` stop it at any moment, and so does leaving the loop that reads. A stopped `COPY FROM` sends `CopyFail` and adds nothing; the server is asked to cancel only if that is not enough, as when it waits for a lock. A stopped `COPY TO` is cancelled on the server, and the data still on its way is read and dropped.
  - An error in the data has its line, and its column when the server knows it, in `PgError.where`.
  - COPY does not tell the types of its columns. With the option `describe`, `copyOut` first asks for those of a query, in the same exchange: they are `CopyOut.fields`, and the locks of that query keep its tables as they are until the copy ends.
  - The binary format is refused. It has a layout for each type, which changes with the version of the server, and everything else here works on the text of values.
- `data.open` (`src/engines/postgresql/datasource.ts`) reads a `SELECT`, `VALUES`, `TABLE` or `WITH ... SELECT` in windows: each one runs the statement again inside `SELECT * FROM (...) LIMIT n OFFSET m`. A result shorter than the first window is run once. Any other statement, one that writes or locks rows included, runs once and to its end, and its first 10,000 rows are kept.
  - The windows in memory are limited to 5,000 rows and 16 million characters. Calls for the same rows share one request, cancelled when all of them are aborted. In a transaction block it is only given up, since cancelling it would break the transaction.
  - Windows must agree on the order of the rows. They never use a parallel plan, and when the plan has a sort they sort all the rows, because `LIMIT` alone moves rows with equal keys. Only the first window may run in parallel, and it is read again when the plan was parallel or had a sort.
  - The order can still change where the server picks another plan for deep windows, or when rows are written meanwhile. An `ORDER BY` that ends with a unique key avoids it.
  - The estimated count is the one of the planner, and comes with the first window. The exact count is a `count(*)`, and keeps the connection until it ends or is cancelled.
- `DataSource.readAll` runs the statement once more, from its start to its end, and gives its rows in pages of about 1 MB (`nextPageRows` of `src/core/pages.ts`, which the CLI uses too). It keeps the connection meanwhile. A statement that ran once is not run again: its kept rows are given.
  - How it reads is the choice of the engine, so an export names none. PostgreSQL gives the rows with `COPY (...) TO STDOUT`, in pieces of about 256 kB: a million rows take a fifth to a third less time than with a portal, and the memory stays as flat. `rowsOfCopy` (`src/pg/copy-rows.ts`) turns the text format into the rows that a portal gives, so every format of an export has the same bytes. The CSV of the server is not written as it is: it quotes other values than ours, and the hidden columns would be in it.
  - It is a portal as before when the statement has parameters, which COPY does not take, when the result has no columns, and when the user has a transaction open: stopping a COPY would break it.
  - The COPY never uses a parallel plan, so that the rows are in the order of the windows.
  - MySQL, MariaDB and SQLite keep their portals, whose pages do not fill the memory either. To read the rows of MySQL as they come, without a cursor, its client would first have to make the server wait.
- A connection that cannot be opened or is gone is a `ConnectionError`, whose `problem` tells why: `password-missing` means that the user has to be asked. What the server refuses is a `ServerError`, a wrong password included: `PgError` for PostgreSQL. Its `problem` tells what it means (see "Engines"), and the UI and the CLI read it instead of the code. COPY to or from the client is a `RefusedError` in `query`, `execute` and `openPortal`, and the connection stays usable: only `copyOut` and `copyIn` run it.
- `state.run` (`src/ui/run/run.state.ts`) holds what the last run gave: for each statement its text, fields, command tag, time and notices, and the `DataSource` of the last one. `closeResults` of `src/ui/run/run.ts` is the only way to drop it with the grid, and `closeContent` does it for a buffer that is not on the screen.
- `src/ui/filter/filter.ts` changes the filters and the sort of the rows. `state.filter.originals` has the statement there was before, for each one it wrote, and `state.filter.chips` what is written above the rows.
- `showRows` in `src/ui/run/rows.ts` makes the grid of a result, for the buffer that ran it. The rows are drawn before the catalog is read: the keys of the columns, the key that the selection knows the rows by and `state.sources` come after, and never when the grid was closed meanwhile.
- The history (`src/ui/history/`) is written by `recordStatement` through `Services.files`, for its owner only. The name of a file has a hash of the scope, the repository and the name of the profile, so two repositories never share one. A failure to write is told once and never stops a run.
  - Several PostuiSQL can write to the same file. `appendText` and `changeText` of `Services.files` both take a lock, a file beside it (`src/config/file-lock.ts`), for the time of one write. Whatever rewrites the history goes through `changeText`, never `readText` then `writeText`: what is added between the two would be lost. A lock that stays a second was left by a crash, and is removed.
  - `StatementResult.id` tells two runs apart. What keeps something about a result compares it, never the objects.
- `Engine.readPlan` asks for a plan and undoes what measuring it did; that of PostgreSQL is in `src/engines/postgresql/explain-run.ts`. Outside of a transaction of the user it goes through `Connection.transaction`, so that no other request of the interface gets into the transaction that is rolled back. `state.explain` keeps the last plan of the buffer until the connection changes.
- The catalog service reads a snapshot of the whole catalog in one request (`src/engines/postgresql/catalog-queries.ts`) and keeps it (`src/db/catalog.ts`) for the connection until `refresh`; indexes, checks and triggers are read for one relation when it is looked at. The policies come with the snapshot, in `Relation.rowSecurity`, with the texts of `pg_policies`. The snapshot includes the system schemas, for completion: what lists relations hides them with `withoutSystemSchemas` unless the user asks. A generated column has no `defaultValue`.
- `createServices` in `src/services.ts` puts the real services together: the only module that knows every implementation. It creates the driver of each engine, and `createServerServices` of `src/engines/drivers.ts` sends each call to the one of the connection. Commands receive theirs in `CommandContext.services`, find a profile and connect with `src/cli/profile.ts`, find a snippet or a report with `src/cli/saved.ts`, and run SQL with `src/cli/query.ts`.
- The real `ConnectionService` connects where the target says. `PGCONNECT_TIMEOUT`, `PGAPPNAME` and `PGOPTIONS` add to it, and `PGSSLROOTCERT` when it names no authorities.
- `analyzeEditability(fields, sql, catalog)` in `src/db/editability.ts` tells for each column of a result where its values are written, or why it is locked, and whether rows can be added and deleted. It does not know about read-only profiles.
  - The server does not say through which alias a column was read. A table that the statement joins to itself is therefore locked: the key in the result could be the one of another row.
  - Rows can be added and deleted when every column that is not computed comes from one table, whose key is in the result. The tables of PostgreSQL itself are always locked.
  - `keyOfRow` gives the key of a row for a change, or null when an outer join found nothing in that table: the cell is then locked too.
- `applyChanges(connection, changes, catalog, engine, options)` in `src/db/apply.ts` runs the statements of `Engine.buildChanges` in one transaction. Give both the same catalog, so that what the user reviewed is what runs.
  - Each statement must write one row. When it writes none, the row is read again in the same transaction, to tell whether it is gone or which columns changed.
  - A failure names the change, its problem and its column when they are known. A constraint checked at `COMMIT` names no change.
  - A connection lost during `COMMIT` rejects with a message that says the changes may have been written: nobody can tell.
  - `data.apply` reads the catalog itself, unless `ApplyOptions.catalog` gives the one the user reviewed the SQL with.
- `DataSource.refresh(update)` tells a source that rows were written: its windows and its count are read again. A statement that ran once, such as `UPDATE ... RETURNING`, is never run again for that. `update` gives each of its rows as it is now, or null for a deleted one.
- `data.importRows` adds rows in one transaction, without the change queue. They are in memory, or given by a `RowSource`, which can be read several times from its first row, as a file can, so nobody has to keep them. Values are checked before they are sent, which names the row and the column at once. Rows are counted from 1 below the header.
  - How the rows are sent is the choice of the engine, so `:import` names none. PostgreSQL takes them with `COPY ... FROM STDIN` (`src/engines/postgresql/copy-import.ts`), as they are read: a million rows add a few MB of memory. MySQL, MariaDB and SQLite first read all of them.
  - The lines of the COPY are ours, in the text format, and not those of the file: its columns can be skipped or in another order, and each value is written by the codec of its column, as it would be in an INSERT.
  - A COPY has 10,000 rows at most. The `statement_timeout` of the server is for one of them, and the foreign keys are checked at the end of each. So a row can refer to another one further in the file, when they are in the same 10,000.
  - COPY goes past the rules of a table, and refuses a table whose policies apply to the user. Such a table receives INSERT statements of 500 rows (`src/db/import.ts`), and so does a foreign table. All the rows are then in memory.
  - The server names the line of most errors, which is the row, since a line break inside a value is escaped. What it checks once the rows are there has no line. The key of a foreign key is then looked for in the rows. For anything else, such as an `AFTER` trigger, the rows are sent again in smaller groups, and undone each time, until the row at fault is known.
- `:import` matches the header with the columns of the open table, whatever the case. It lists the headers the table does not have and asks before skipping them, then shows the first rows. In the file, an empty field is NULL and `""` is empty text. A column that is not in the file takes its default, and one that the server computes is skipped.
  - The file is read twice (`src/ui/import/csv-file.ts`): to its end before the preview, which counts its rows and finds its mistakes, then to import it. When its header, its number of rows or their length are no longer the same, nothing is written.
- `catalog.ddl` reads the SQL that creates a relation from the server each time, in one request with an empty search path: every name is qualified, and the text means the same on any connection. A partition is a table created with all its columns, then attached. The SQL does not create the types and functions it uses, nor tell the owner, privileges, comments, row security, rules, tablespaces and statistics settings.
- `Services` takes the connection as an argument (`catalog.snapshot(connection)`, `data.open(connection, sql)`), and no service holds a "current" one.
- Do not compare these objects by identity (`===`): the native build may copy an object when it is passed as another type. Compare ids, or scope and name.
- `services.clipboard` copies with the tool of the system, which reads the text on its standard input: `pbcopy` on macOS, Windows PowerShell on Windows, and on Linux `wl-copy` under Wayland, else `xclip`, else `xsel`. A tool that fails is an error that says what to do.
  - Through SSH, or when no tool is installed, the terminal copies the text: it receives an OSC 52 escape sequence. A terminal that does not know it ignores it, and PostuiSQL cannot tell. In tmux 3.3 and later, this needs `set -g allow-passthrough on`.
  - Many terminals drop a long sequence, so past 74,994 characters of base64 (56 kB of text) the copy is refused.
  - `read` gives its text at once, for the register `"+` of the editor, with `pbpaste`, PowerShell, `wl-paste`, `xclip` or `xsel`. What went to the terminal, or is not copied yet, is given from memory. Through SSH, nothing else can be read: a message says to paste with the keys of the terminal.
  - `--demo` uses the real clipboard too, and `:export` writes real files there.
- `services.files` works on the disk, for files the user chose and the state of the app. `writeText` replaces a file in one step, as the configuration files are, and `~` at the start of a path is the home directory. `openWriter` does the same for a file written in parts: it is a hidden file beside the target, `.<name>.<random>.tmp`, until it is finished. A program that is killed leaves that file. `openReader` reads a file in parts of 256 kB, which never cut a character. It does not wait, as a function that waits weighs several times more in the executable: who reads a long file calls `nextTurn` between the parts.
- `src/core/fakes/` has every service in memory (`createFakeServices`), with controls to delay, fail and inspect calls. It is what UI tests and the demo run on.

Rules that keep parallel work from colliding:

- A feature adds its own files and edits no shared one. `scripts/generate.ts` finds panels, tabs, actions, states, features, commands and engines by the names of their files, listed in `CLAUDE.md`, and writes the registries in `src/generated/`. That directory is not tracked: `npm ci` and the npm scripts write it.
- What a feature keeps is in a `<name>.state.ts` file and appears as `state.<name>`. It is about one connection, unless the file has `export const shared = true`: see "Several connections". What it adds to the shell (work at start and stop, something drawn over the panels, taking the keys and what is typed) is in a `<name>.feature.ts` file.
- A panel is a file of `src/ui/panels/` and a results tab a file of `src/ui/tabs/`. The number of a panel is its place on the screen, down the sidebar, then down the main pane. The shell draws the frame around them. They never import each other: they share the state (`src/ui/state.ts`), and a test enforces it.
- The UI is one state object, actions that mutate it, and async effects that go through `Services` and then redraw.
- Every key binding is a registered action with an id and a description. Help, hints, documentation and remapping are generated from that registry.
- `npm run docs` writes the generated documentation: `docs/keys.md` for the actions and the commands typed after `:`, `docs/config.md` for the settings, and `docs/cli.md` for the command line. Run it before the tag of a release, not in each ticket: the release stops when it is out of date. Only a ticket that changes a setting or a theme token runs `npm run docs -- docs/config.md`.
  - The innermost context wins. An action with `yields` leaves its keys to the contexts around while it has no use for them, as `n` does in a list without a search.
- A feature exports its actions as a function of the app. An action with a `hint` is in the hint line wherever its keys work. Its `short` label is used when there is no room for every hint. The help lists every action, starting with the contexts of the focus. Those that change the layout have a `group` of their own, after the others that work everywhere. The help answers every key: one that does nothing there, or a click, is named in its border with the key that closes it.
  - Its search (`src/ui/help-search.ts`) leaves only the lines that have every word typed, in their keys, description, id or section. A key is found from its start, as it is shown or as the configuration names it: `gd` does not find `PgDn`, and `pagedown` does.
- A panel says which of its components has the focus (`component`), so that `component:<name>` bindings apply.
- Lists and trees are one component. `src/ui/components/list.ts` holds the items, the cursor, the folds and the search; `list-view.ts` draws the rows in view and nothing else. A panel fills its list with `setItems`, draws it with `drawList`, and names it in `list`: the keys of `src/ui/list.actions.ts` then work on it, and `openItem` receives the item to open. A feature that takes the keys of the panels does the same, with `list` among the components of its `focus`.
  - A tree is a flat list in reading order, where each item has a depth. A search also looks in folded branches, and unfolds the one of the match.
  - `drawList` keeps the size of the view and its first row in the list. What else writes to the state while drawing keeps the same kind of thing: `drawEditor` (`editor.scroll` and `editor.rows`), `drawDialog` (the size of its body), `drawGrid`, `drawDashboard` (its width and its first line), and `drawDetail` and the other texts that scroll with a `RowScroll`.
  - A row is drawn with the theme it receives, whose colours suit its background, the cursor included.
- While a search is typed, `state.searching` takes every key. Whatever can be searched gives its own `TypedSearch` to `openSearch`, and the keys that edit the text are the same everywhere. With a `component`, the keys of that component work too and go first, as in the history. `modeOf` gives the mode of the next key; `state.mode` is only that of the panels.
- Commands typed after `:` are registered like actions: a feature exports them as a function of the app, in a `<name>.commands.ts` file of `src/ui/`. The help lists them.
  - A `Command` has a name, aliases, an argument hint and `run(argument)`, which gets all that follows the name as one text. A hint that starts with `<` is an argument that must be given; without a hint, nothing may follow the name. The command line checks both before `run`. `q!` is a command of its own, not an option of `q`.
  - The line is closed before the command runs, so it can open a dialog or the help. A dialog opened meanwhile by an effect goes first, and the line is there again after it.
  - The history lasts as long as the session. It keeps the lines that were wrong, to correct them.
- A component that edits text with modes of its own, such as the SQL editor, is the `input` of its panel and takes each key before the keymap. It gives back the keys it does not use, count included, and the keymap takes them in order. Its commands are registered as actions like any other, and it reads the keys in force from the keymap.
- The SQL panel shows `state.editor`, which is the one of the active buffer. `openObject` opens a buffer, with `SELECT * FROM schema.table;` for a table or with the text it is given, or shows the one there is as it was left and ignores the text. It returns whether the buffer is new. The title ends with `[+]` while the text differs from what was opened or saved. All editors share the registers, and those of a connection share the last change. The editor goes back to normal mode when its panel loses the focus.
- The text objects are in `src/ui/editor/objects.ts`, and are those of vim 9.1. `node scripts/vim-cases.ts` compares `test/fixtures/vim-objects.ts`, where the tests have their expected texts, with the vim of the machine.
  - Two are not as in vim. A quote that is doubled is a part of its string (`'it''s'`). `is` is the statement that `Enter` would run, and `as` takes its semicolon too, with the blank lines after it, where vim has sentences.
  - Their keys are bound in visual mode, in the context `component:text-objects` around `component:editor`, and the editor reads them after an operator too. So a user who gave `i` or `a` to a motion keeps it, without a conflict: the objects that start with that key need other ones.
  - The editor of a value over the panels has them, apart from statements. A cell being edited is edited as in a shell, and has none.
- `.` repeats the last change as vim 9.1 does (`src/ui/editor/repeat.ts`, with its cases in `test/fixtures/vim-repeat.ts`). It keeps the command and what was given to it, not the keys.
  - A command that changes the text calls `#remember` of `Vim` before it does, and is then the last change. One that could not be done does not, so the change before it stays.
  - What is typed in insert mode goes through `insertText`, `deleteBefore`, `deleteAfter` or `complete`, which keep what became of it: a bracket that was closed is closed again, and a suggestion is whole. An edit of the buffer that goes past them is not repeated.
  - After an arrow or a click in insert mode, only what is typed since is repeated, and a count before `i` is lost.
  - A change of a selection is repeated on as much text from the cursor, whatever the count.
  - It is the same in the editor of a value over the panels, and is not in a cell being edited.
- The registers are those of vim 9.1 (`src/ui/editor/registers.ts`, with their cases in `test/fixtures/vim-registers.ts`): `"a` to `"z`, `"A` to `"Z` to add to them, `"0` for the last yank, `"1` to `"9` for deletions, `"-` for the deletion of a part of a line, `"_` to throw away, `"+` or `"*` for the clipboard, and `""`. `Ctrl+r` and a name insert one in insert mode, and `:registers` lists them.
  - As in vim 9.1, and not as its help says, a deletion with a name also goes to `"1`.
  - `.` uses the register of the change again: `"Add` adds again, and `"1p` then `.` puts `"2`, then `"3`, up to `"9`. A name typed before `.` is for a change that had none. A text inserted with `Ctrl+r` is repeated as that text.
  - As before there were names, what is yanked without one is also copied to the clipboard, and what is deleted is not. With a name, only `"+` and `"*` are copied.
  - `"+` is read from the system each time. The editor waits for the answer, 5 seconds at most, since the next keys act on the text with it. `p` alone never reads it.
  - They are shared by every connection and by the editor of a value, and last until PostuiSQL closes. They are never written to the disk, because a text that was yanked can be a password or the data of a customer. Nothing is kept in memory for a register before it is used.
  - There is no `".`, `"/`, `"%`, `"#`, `":`, `"=` or `"~`: a message says so. `:registers` is a command of the panels, and a cell being edited, as in a shell, has no registers.
- The macros are those of vim 9.1 (`src/ui/editor/macros.ts`, with their cases in `test/fixtures/vim-macros.ts`). `q` and a letter, a digit or `"` record the keys in that register until `q`, and a capital adds to it. `@` and a name play a register, with a count, and `@@` plays the last one again. The bottom of the panel says `recording @a`.
  - What is recorded is the keys that the editor used. A key that it gives back to the app, such as `Enter`, `:` or `Tab`, is not, nor is the mouse. A suggestion that was accepted is recorded as its text.
  - A macro is a text: it can be put with `"ap`, changed, and yanked again with `"ay$`. A key without a character is its name between two `U+0080`, and a line break in lines that were yanked is `j`, or `Enter` where something is typed.
  - A macro cannot run a statement, nor leave the editor, and no setting changes that: what writes to a database is run by someone who sees it. At a key that the editor does not use, it stops and says which one.
  - As in vim, a command that cannot be done ends the macro and its count, such as `j` on the last line, and nothing that is typed in insert mode does. A motion says it with `undefined` or `fails`, and a command with `#fail` of `Vim`.
  - One undo takes back a whole `@a`, with its count. `.` repeats its last change, not the macro.
  - A long one is played by turns of about 12 ms (`src/ui/editor/play.ts`), between which the screen is drawn. Meanwhile the keys and the mouse do nothing in the editor, except `Ctrl+c`, which stops it. So does leaving the editor, or another connection that comes on the screen. One that plays itself without end stops after 100,000 times.
  - The buffers of a connection and the editor of a value share the macro being recorded and what `@@` plays. A cell being edited has no macros.
- The marks are those of vim 9.1 (`src/ui/editor/marks.ts`, with their cases in `test/fixtures/vim-marks.ts`). `m` and a letter set one, `'` and the letter go to the first character of its line, and the backtick and the letter to its exact place. After an operator, `'` takes whole lines, and the backtick the text up to the place. `:marks` lists them.
  - Small letters belong to a buffer. A capital is in one buffer of the connection only, and going to it shows that buffer, where a macro goes on. After an operator, it must be in the buffer on the screen.
  - They follow the text by whole lines, as in vim: a change in the line of a mark does not move its column, unless the line is joined to another one. A mark goes with its line when whole lines are removed, and comes back with an undo. A capital stays at that line number.
  - `''` and two backticks go back to where the last jump was made: `gg G { } / n N`, a mark, an undo or a redo. Before any jump, that is the start of the text. `m'` sets it. A command that jumps calls `#jump` of `Vim`.
  - An edit of whole lines gives `replace` of `TextBuffer` its first line. Without it, the marks of a line that is removed would go to the line before.
  - Two things are not as in vim. In a buffer that a capital mark has just shown, `''` goes to where its cursor was, and `Ctrl+o` to the buffer before. A capital mark goes with its buffer when it is closed, since there may be no file to open again.
  - A text that is replaced as a whole, by `:format` or `$EDITOR`, keeps its marks at the same line numbers. They last until the buffer is closed, and are never written to the disk. Nothing is kept in memory for a buffer before a mark is set or a jump is made.
  - There is no `:delmarks`, and no mark that vim sets itself, such as `'<`, `'.` or `'[`. The editor of a value has its own marks, without `:marks`, and a cell being edited has none.
- `src/ui/editor/pairs.ts` says when a bracket or a quote that is typed in SQL is closed (`editor.auto_pairs`), from the tokens of the text.
  - `(`, `[`, `'` and `"` are closed at the end of a line or before a space, and never in a string or a comment. Typing the closing one goes past the one that is there, unless a bracket before it in the statement still needs one. Backspace in an empty pair deletes both sides.
  - Typing a text to its end gives that text, with pairs or without: a doubled quote stays one string. A paste is written as it is. Values edited over the panels have no pairs, since text has apostrophes.
- Scrolling by lines (`Ctrl+x Ctrl+e` as when vim inserts text, since `Ctrl+e` opens `$EDITOR`, and `Ctrl+y`) works as the wheel does: the cursor only moves to stay in view, and keeps its column.
- The buffers are in `src/ui/buffers/` and `state.buffers`. What the active one holds is in the fields of the state (`open`, `editor`, `tab`, `grid`, `sources`, `run.results`, `run.failure`, `parameters.shown`, `parameters.failed`, `filter`, `explain`, `structure`): a feature reads and sets those, and does not have to know that there are other buffers. `contentOf` reads any buffer.
  - What a feature keeps for a buffer besides these fields has to be added to `BufferContent`, or it stays on the screen when another buffer is shown. What is typed over the rows, such as the value of a cell or the conditions of the filter builder, is closed by `settle` instead.
  - Work that ends later must remember `state.buffers.active` when it starts, as a run does in `state.run.buffer`: another buffer can be on the screen by then.
  - `setRows` gives a buffer its grid and its sources, be it on the screen or not. The rows of a buffer that is left are no longer counted, since the connection answers one request at a time.
  - `showBuffer` and `openObject` add the buffer that is left to those `Ctrl+o` goes back to, and close a report that hides the buffers.
  - A jump (`state.buffers.back` and `forward`) leads to a buffer as it was left. What shows other rows of a table in its buffer calls `replaceRows` (`src/ui/buffers/jumps.ts`): the jumps to that buffer then remember its statement and its cell, and `walkJumps` runs that statement again. Never call it for a buffer where the user typed: going back would run what they typed.
- `src/ui/follow/` follows foreign keys, with the links that `src/db/linked-rows.ts` finds in the snapshot that the Schema panel read.
  - The server does not say through which alias a column was read. In a statement that reads a table twice, only the cell under the cursor is sure to be of its row.
  - The rows of a list are counted one table after the other, in read-only transactions, for 5 seconds at most in all. Those that the server refuses or has no time to count are listed as `not counted`, and so are all of them while the user has a transaction open.
- The suggestions of the SQL editor (`src/ui/editor/completion.ts`, `state.completion`) come from `complete` of `src/sql`. The panel gives them each key first, in the context `component:completion`, and the editor gets all the others.
  - The list opens after a character of a name or a dot, and after a space where a relation is expected. It closes when the word is complete, so that `Enter` breaks the line. `Ctrl+Space` or `Ctrl+n` opens it anywhere, also on a complete word.
  - It is below the line of the cursor, or above it when there is no room, and never over it. A letter tells the kind: `T` relation or alias, `C` column, `S` schema, `F` function, `K` keyword.
  - What is accepted belongs to the undo step of the insertion.
  - Reading a long text takes more than a frame. `EditedTokens` (`src/sql/edited-tokens.ts`) reads again only the tokens around an edit, and both the colours and the suggestions use its tokens. They move with the next edit, so nothing may keep them.
  - The names are those of the catalog of the connection. It is read when the first suggestion is needed, without blocking the editor, and the list is completed when it arrives. The catalog service is asked again each time the list opens, so a `refresh` is followed. Without a connection, keywords and functions are suggested.
- A results tab can have a `footer`, written in the border of the panel, a `component`, or a `list` with its `openItem`, as a panel does. With both, the keys of lists win over those of the component.
- The Structure tab (`src/ui/structure/`, `state.structure`) lists the columns, indexes, constraints, foreign keys in both directions and triggers of the open table, each part with its own titles. A view only has the parts that are not empty.
  - When a table has policies, or its row security is enabled, it also has whether they are applied, to the owner too or not, and the policies. A row is cut at the edge of the panel: `Enter` on a policy opens its `CREATE POLICY` statement in the overlay of the cell detail, which scrolls and copies it.
  - It reads when it is drawn, once for each table, and again after the Schema panel has read the catalog. What it shows is from the last read: `R` reads again. The count of the rows behind it is given up first, as it would keep the connection.
  - When no column of the last result comes from the open table, that result is another query: the tab lists its columns and their types. So it does for a query without a table, such as a snippet, once it ran.
  - Types have their usual short names, as in the grid: `timestamptz`, `varchar(20)`. The DDL has those of the server.
  - Exclusion constraints are only seen as indexes there, and in the DDL.
- A feature drawn over the panels can have such an `input` too, as the editor of a value does.
- The grid (`src/ui/grid/`) knows a `DataSource` and nothing of SQL or connections. `Grid` holds the cursor and the rows in memory, `drawGrid` draws it, and its keys are in the context `component:grid`.
  - It asks for the rows in view when it is drawn, since a resize is only seen there, then for a page around them. It cancels what was scrolled past, and keeps about 10,000 rows.
  - The end of the rows is unknown until a window that is not full is read. `G` counts the rows first, and moving meanwhile gives the count up.
  - The footer has the estimate of the planner (`row 12 of ~1000000`), then the exact count. A `Grid` with the option `count` counts the rows by itself once nothing was read for 300 ms. As the connection answers one request at a time, that count is given up as soon as rows are needed or something else runs, and after 10 seconds: the estimate then stays. It is not made in a transaction, where giving it up would not stop the server.
  - A `GridColumn` has the `kind` of its codec: `columnOf` makes one, and `cells.ts` draws its values. Drawing reads only the start of a long value, so its length costs nothing.
  - NULL is `ui.null_text`, muted and in italics, and empty text is a muted `''`. Control characters, and those that change the direction of the text, are escapes such as `\n`. JSON is written without the spaces between its parts.
  - What must stay in view when a cell is cut is its `tail`: the size of a `bytea`, the time zone of a timestamp, and the ` →` of a value that points to another table.
  - `/` looks in the rows in memory (`RowSearch`), in the text the server sent and not in what a renderer makes of it, except that a boolean is `true` or `false`. NULL never matches. The footer counts the cells that match, and the rows searched when some are not in memory: `match 3 of 17 in 400 loaded rows`.
  - A search is done by turns of a few milliseconds, so that a key is answered within a frame. What was found is kept with each window of rows and dropped with it. Rows that arrive later are searched too.
- `src/ui/queries/` has the tree of the Queries & reports panel and what changes its files (`state.queries`). Whatever writes a snippet or a report calls `loadQueries` afterwards.
  - `followFiles` reads the files every two seconds, only while the panel has the focus or a snippet is open. What it read is dropped when a file was read or written meanwhile (`state.queries.reads`).
  - A file that cannot be read is told when it is found. The wrong lines of the header of a snippet are told when it is opened.
- `openSnippet` (`src/ui/open-snippet.ts`) shows the buffer of a snippet from any panel, as `openTable` does for a table: what was typed there is never run by opening it. `state.open` then has its scope and its name.
- The Chart tab (`src/ui/charts/current.ts`, `state.chart`) keeps the rows it has read, and what it made of them for the last result and mapping. `chart.feature.ts` starts the reading when the tab is drawn. While a statement that ran again is read, its previous chart stays.
- The queue of changes is `state.queue`. A feature modifies it with the methods of `ChangeQueue`, and the Changes panel, the counts and the marks of the grid follow by themselves.
  - `state.sources` says which tables the rows of `state.grid` come from. It is empty until the catalog was read, so read it when it is used. Whoever sets the grid sets both, with `setRows`, and gives the grid `queuedChanges(queue, sources)`: the marks of the rows, and the new values, which are drawn in place of those that were read, bold and in their own colour. A deleted row is crossed out.
  - `queuedNewRows(queue, source)` gives the grid the new rows of its table. They are lines among the rows of the result, where they were added: `Grid.newRow` is the one under the cursor, and `Grid.row` is always a row of the result. They keep their place when the statement runs again and when their insert is undone and done again. In another grid of the table, they come first.
  - A new row cannot be selected or copied, is not searched, and the rows cannot be filtered by its values. It leaves the grid when it is applied: it is then among the rows of the server, if the statement gives it.
- `src/ui/row-editor/` adds and deletes rows. `rowTargetOf` tells their table, or why they are locked.
  - `o` adds a row above the cursor, and as many as the count. Its cells show `DEFAULT` until they are edited, those that have no default included.
  - `dd` deletes the selection, or as many lines as the count. A new row leaves the queue instead. The values that were read are compared when the queue is applied, so a row that changed elsewhere is not deleted.
  - `p` adds the rows copied last below the cursor, as many times as the count, with the values the server sent. The primary key, the identity columns and the generated ones are left to the server. The rows must come from the same table, with their key. Pressed while they are still read, as in a fast `yyp`, it waits for them.
  - Each row is one step to undo. A key adds or deletes 10,000 rows at most.
  - A new row without a value for a column that needs one is flagged with `!` in the Changes panel, and named above the SQL of the review. It can still be applied, since a trigger may fill the column.
- `src/ui/cell-editor/` edits a cell of the grid in its place (`state.cellEditor`). `Enter` and `Tab` put the value in the queue; nothing is sent to the server.
  - `targetsOf` and `cellTarget` tell what a cell is written to, or why it is locked. They use the catalog that the Schema panel read last, so `R` there is enough after a table changed.
  - The codec of the type checks the text. NULL is refused where the column does not take it, and the default where there is none. The reason is shown under the cell, or above it when there is no room, and the editor stays. Lengths, foreign keys and other constraints are for the server, when the queue is applied.
  - A text that was not modified is queued as it was read, without the codec, and one that is the original again removes the change.
  - A queued value is what is edited next. A row queued for deletion is locked.
  - `Tab` goes past the cells of the row that are locked or hidden. After the last one the editor closes.
  - What can be put in the cell is listed below it (`src/ui/cell-editor/suggestions.ts`): the labels of an enum, `true` and `false`, `now()` for a timestamp, the rows a foreign key can point to, then `NULL` where the column takes it and `DEFAULT` where it has one. The list of an enum or a boolean is there at once, any other once something is typed.
    - The first suggestion is highlighted only while what is typed is not a value of the type. An id, or any text in a text column, is therefore queued as it was typed, whatever the list shows.
    - `now()` puts `now` in the cell, which the server reads as the time when the changes are applied.
    - While the list is there, `Ctrl+n` moves in it instead of putting NULL: `NULL` is then one of its lines.
  - The rows of a foreign key are found by the start of their key or a part of their label (`src/db/referenced-rows.ts`). The label is the first column of type `text` or `varchar`, or else the first that holds text in another type, such as a domain or `char(n)`.
    - They are read 150 ms after the last key, 50 at most, and the search before is cancelled. It has 10 seconds.
    - Each search has a read-only transaction of its own, so that cancelling it never breaks one of the user. While the user has one open, nothing is searched and the cell says so.
  - A pasted text keeps its line breaks, unlike in the other fields: it is data. They are drawn as escapes.
  - Rows that are replaced close the editor, with a message: `closeResults` does it, and so do applying the queue and showing another buffer.
- `src/ui/value-editor/` edits a value over the panels (`state.valueEditor`), with an editor like the one of the SQL panel. `E` opens it on any cell, and `Enter` when the value is JSON, a text or an array that the grid cuts or that has several lines.
  - JSON and arrays are laid out with one value on each line, and `=` does it again. A JSON value is never parsed into objects: numbers keep all their digits.
  - JSON with a mistake is not queued: the message gives its line and column, and the cursor goes there. `jsonProblem` finds it, since the positions of `JSON.parse` depend on the engine.
  - JSON is queued without spaces between its parts, for `json` as for `jsonb`. A text is queued exactly as it is typed, and an array as its codec writes it. What only differs from the original by its layout is no change.
  - The line breaks of Windows are kept. A text that mixes several kinds can only be edited in its cell, since the editor could not give them back.
  - NULL and the default open as an empty text, and stay as long as nothing is typed. To put them in a cell, use the editor of the cell.
  - The commands of the app do not work while it is open: `openLine` is given the only ones that do, `:w` and `:q`.
  - Columns are as wide as the widest content seen, up to 28, and do not shrink while scrolling. `<` and `>` choose another width, from 2 to 160 and never more than the panel; `z=` goes back to the width of what is in view.
  - `zc` hides a column, but not the last one shown. `zo` lists every column with its type: picking one goes to it, and shows it if it was hidden. `/` does not look in hidden columns. The border of the panel counts the hidden columns.
  - `Grid.column` is always an index in `Grid.columns`, hidden ones included. Move with `moveColumns` and `goToColumn`, which skip them.
  - The widths and the hidden columns are in `Grid.choices`, by the name of the columns. They belong to a buffer: what replaces the grid of a buffer, such as a new run of its statement, passes them to the next one.
- `src/ui/report/` shows a report (`state.report.opened`). `openReport` opens one from any panel and `closeReport` closes it; `openObject` closes it too, since it changes what the hidden panels show.
  - `hiddenPanels` of `src/ui/actions.ts` lists the panels that are not on the screen: the SQL panel while a report is open. `focusPanel` gives the focus to the results panel instead, which draws the dashboard.
- The review (`src/ui/review/`, `state.review`) shows `BEGIN`, each statement and `COMMIT`, made from the queue and the catalog when it opens, and applies exactly those. It is refused on a read-only profile, without a connection, and while the user has a transaction open.
  - While it applies, `state.run.running` is true: neither another statement nor the end of the connection can come in the middle. A count of the rows on the screen is given up, since it would keep the connection.
  - A success empties the queue with its undo history, since undo must not bring back what is written. `Grid.refresh` then reads the rows of every buffer again, once they are in view, so they have the values of the server, computed columns included, and so does the Chart tab. The cursor, the widths and the hidden columns stay, and the selection is cleared.
  - A failure keeps the queue and marks the statement at fault with `!`. `Enter` then goes to its change and never writes, so that pressing it twice is safe; `a` applies again.
  - The rows are not read again after a conflict. A change keeps the value it was made from, so it has to be dropped, then made again on the new rows.
  - `OpenedReport.zoom` is how far the block that is shown alone is scrolled, and null among the blocks. That block is always the one under the cursor. Its keys are in a context of their own, `component:report-block`.
  - `edit.ts` changes its blocks. Changes wait for one another in `OpenedReport.saving`, and only `setBlocks` replaces the blocks. The runner looks for the next block that waits each time, so blocks can come, go and move while a refresh runs.
- `K` in the grid opens the whole value of the cell over the panels (`src/ui/detail/`, `state.detail`). JSON is indented, text is wrapped, and `bytea` is a hex dump.
  - The value stays as the server sent it, and `y` copies exactly that. JSON is laid out without being parsed, so numbers keep their digits and repeated keys stay.
  - Rows are laid out from the start and only as far as they are shown. The number of rows is therefore unknown until the end was reached, except for a short value or a `bytea`. `G` lays out all of it.
  - After a resize, the same part of the value is in view.
- `src/ui/session.ts` holds the connection of the interface: `state.session.connection`, to `state.profile`. `connectTo` and `connectToServer` open it, `switchDatabase` replaces it by one to another database of the server, `disconnect` closes it, and nothing else sets either of them.
  - `state.profile` has a `scope` of null for a server given by a URL (`connectToServer`). Whatever is kept about a connection, on the disk or in the keychain, must leave those out.
  - `src/launch.ts` reads the argument of the command line, and `openStart` of `src/ui/start.ts` connects to what it found. Without an argument, `offerOf` looks for `DATABASE_URL` (`src/config/database-url.ts`), and `takeOffer` of `src/ui/profiles/temporary.ts` adds it to the panel, in `state.profiles.temporary`.
  - The new connection is opened before the previous one is closed, so an attempt that fails or is cancelled changes nothing. The rows and the tables of every buffer go with the connection; what the user typed stays.
  - The queued changes are about the database of the connection. Leaving it asks first, then empties the queue and its history.
  - A password is asked when none is found or when the server refuses it, whatever its source. Any other failure is a dialog with the whole message, which offers to try again.
  - The offer to save a typed password is made once for each profile when the user declines it, until the interface closes. Without a keychain there is no offer, and the reason is given once.
  - `:db` lists the databases of the server and `:db <name>` goes to one. The user, the encryption, the read-only mode, the options and the password stay the same. `state.session.password` keeps the password in memory, as a `Secret`, until the connection is left.
  - `state.profile` has the settings the profile had when it was connected to, whatever the database in use. `connection.target` says which database is in use: read it, not `profile.database`. When they differ, the status line shows `shop-local/analytics`, and `Enter` on the profile goes back to its own database. A server opened from a URL has no saved profile: its name follows the database.
  - Closing the interface cancels what is running and closes the connection.
  - What shows something of the database adds itself with `followConnection`, and is called each time the connection is replaced or closed.
- The schema panel (`src/ui/panels/schema.ts`) lists the relations by schema, those of the search path first. System schemas are hidden until `.` shows them, folded.
  - A letter before the name tells the kind: `t` table, `p` partitioned table, `f` foreign table, `v` view, `m` materialized view. The border of the panel gives it in full for the row under the cursor. The number is the estimate of the planner.
  - `R` keeps the cursor, the folds and, when it fails, the tree. What a previous connection was still reading is dropped.
  - `openTable` (`src/ui/open-table.ts`) shows the buffer of a table from any panel, with the focus on its rows. It runs the statement only when the buffer has no rows, and never one that was typed there: the focus then goes to the SQL panel.
- `src/ui/profiles/` creates, edits, duplicates and deletes profiles. The form comes back with what was typed when the file cannot be written or when the user declines a warning.
  - `sslrootcert` has no field. It is kept from the profile or from the URL, and the form says so.
  - A new name or scope takes the password along in the keychain. A duplicate has none.
  - Editing the connected profile leaves its connection as it is. The connected profile cannot be deleted.
- The status line shows where the connection goes and the version of the server when there is room left for them.
  - `Space` selects a row, or no longer, and goes down. `V` starts a range that follows the cursor. `Space` ends it: its rows are selected, or no longer when they all were. `Esc` forgets the range, then clears the highlights of a search, then an error, then the selection. A search extends the range.
  - A selected row is known by its primary key (the `key` option of `Grid`), so it stays selected when rows before it are added or removed. Without a key, or while it is not loaded, it is known by its place. The selection belongs to the grid: a statement that runs again has a new grid, and nothing selected.
  - What works on the selection asks `grid.selectedCount`, awaits `grid.selectedRows()`, which includes the range and reads the rows that were never loaded, then calls `grid.clearSelection()`. A range has 10,000 rows at most.
- The Relations tab (`src/ui/relations/`, `state.relations`) draws the layout of `src/db/relations-layout.ts` from the snapshot that the Schema panel read. What a table references is on its left, and what references it on its right.
  - `Enter` changes the centre and nothing else: the open table, its statement and its rows stay. Opening another table starts again from it, at depth 1.
  - The box with the focus has a thick border, and its lines stand out. The border of the panel gives its full name, and counts the tables and the foreign keys there is no room for. Zooming the panel makes room.
  - The diagram is laid out while drawing, and only when the tables, the centre, the depth or the size changed.
- `src/ui/copy/` copies from the grid. `y` copies the value under the cursor, or the selected rows, or that many rows with a count. A second `y` on the same cell within a second copies the row instead: `yy` cannot be an action of its own, since the keymap refuses keys that start with those of another action.
  - Rows are tab-separated, with a header. `:copy` writes the selected rows, or the one of the cursor, in the format it is given. The values are those the server sent: queued changes are not in them.
  - Hidden columns are not copied, and the message says how many there are. `sql` needs plain columns of one table, and names the one to hide when there are others.
  - The selection is cleared once it is copied, and stays when the clipboard fails.
  - `state.copy.rows` keeps the rows copied last, hidden columns included, with their fields and `state.sources`. They are kept even when the clipboard fails. Copying one value does not replace them.
- `:export` (`src/ui/export/`) writes the selected rows in a file, or every row of the statement when none is selected. Every row is read again from the server and written as it comes, so the file is of the moment of the export, not of what the grid shows. Queued changes are not in it.
  - Without a path it asks for one, and suggests the name of what is open. It asks before it replaces a file, and again when one was created meanwhile. The file only appears once it is complete: a cancelled or failed export leaves what was there.
  - Until it ends, the connection does nothing else: rows that are not in memory and other statements wait. `Ctrl+c` cancels it. In a transaction, it stops after the page that is being read, to keep the transaction open.
  - Hidden columns are left out, and `sql` needs plain columns of one table, as for `:copy`. The values of identity columns are written, and the sequences of the target table do not follow.
- `AppState.mode` is the mode of the app, unless the component with the focus has its own (`mode` of a panel or a tab), such as the visual mode of the grid. `modeOf` tells which one counts. What takes all the keys over the panels, such as the help, is in normal mode unless it has its own, whatever the mode of the panel behind.
- Leaving the interface goes through `app.quit()`, which asks the guards added with `app.guardQuit()`. A guard that returns false keeps the interface open and says why. `app.close()` leaves without asking.
  - `src/ui/quit/` is the guard of the app. `unsavedOf` finds everything that would be lost, so that there is one question: add to it rather than adding another guard that asks.
- An effect asks the user with `confirm`, `prompt`, `select` and `form` (`src/ui/components/dialog.ts`), which give a promise of the answer: null, or false for `confirm`, when the user cancels. One dialog is shown at a time, the next ones wait. It takes every key, and leaves the focus and the mode of the panels as they were, except that it ends a search being typed. `select` shows a list like any other. In a `danger` confirmation, `Enter` says no unless the user moves to the other button.
  - A form can take a pasted text (`onPaste`), or one that was typed when the user leaves its field (`onTyped`), say something below its fields (`note`), run a check without closing (`check`, started by an action that calls `checkForm`), and have keys of its own (`component`). While a check runs, `Esc` and `Ctrl+c` only cancel the check.
  - A field of text can suggest values (`suggest`, `src/ui/components/form-suggestions.ts`), for what is too long to go through with `h` and `l`. It gives all of them from the values of the form, and the form lists those that have what is typed. The list is there once something is typed, or with `Ctrl+n` and `Ctrl+p`, which show everything in a field where nothing was typed. No line is highlighted until the user goes to one, since any other text can be typed.
- `inform` shows a message that is too long for the status line, until the user closes it. `confirm` and `inform` can show rows between their message and their buttons, as a `DialogBody`: `j` and `k` scroll them when they do not fit.
- `notify` queues the messages of the status line. One is shown for 4 seconds, or 8 for a warning, from the moment it is on the screen, whatever its length. An error goes first and stays until `Esc` dismisses it. Other keys do not change how long a message stays.
  - A message about the layout also leaves as soon as the screen makes it untrue, whatever does it: a key, a command or the size of the terminal. `Panel 6 is hidden. g6 shows it again.` leaves with `g6`, and what is refused in a zoomed panel leaves with the zoom. The messages about something else stay, and `:messages` has them all. One that is told only once and leaves while it still waits behind another is told again the next time.
  - In the code, `say` (`src/ui/panel-sizes/say.ts`) takes what must stay true with the message, and `Feature.prepare` checks it before each frame. A new message about the layout goes through `say`.
  - `messageLines` (`src/ui/status.ts`) tells whether a message needs rows of its own. The keys typed so far do not count, so that the panels do not move while a sequence is typed. The screen that `Feature.draw` and `app.screen()` give does not have these rows, so what is over the panels leaves them visible. A dialog can cover them.
  - `:messages` or `g<` (`src/ui/messages/`) lists the last 200 messages of the session with their time, the newest one last. They are in memory only. A connection that failed is there too, once its dialog is closed. A message never holds a password.
  - A message has the colour of its level (`messageColor`), or that of plain text where the theme has a contrast below 3 for it, as pale palettes do. In the list, the time always has the colour of the level.
- Work that can take long runs inside `busy` (`src/ui/busy.ts`): the hint line shows it with the time it takes, and `Ctrl+c` aborts its `AbortSignal`. The work can change what is shown, to tell how far it is. `Ctrl+c` never leaves the interface.
- Another program that needs the terminal runs inside `app.lendTerminal()`: the interface gives the terminal back, waits, then takes it again and draws everything. `src/ui/terminal.ts` is the only module that starts the app of `tui`. It uses the streams of `standard-streams.ts`, not `process.stdout` itself: the native build copies that object when it is passed on, and the copy never sees the terminal change size.
  - The native executable on Windows does not read the console through scriptc 0.6.0, with which arrows, `Esc`, the mouse and `é` do not arrive and a new size of the window is not noticed. `src/ui/windows-console.ts` calls `kernel32.dll` itself, without ever waiting. With Node, and on other systems, it does nothing.
- `Ctrl+e` gives the text of the SQL panel, or the value being edited, to `Services.externalEditor`, in a temporary file (`.sql`, `.json` or `.txt`) that only the user can read and that is removed afterwards. The command goes through the shell, so it can have arguments. What comes back is one undo step. When the editor fails (`:cq` in vim), the text stays as it was. An editor with a window of its own has to be told to wait, as `code --wait`.
- Components draw with theme tokens, never literal colours. Only `src/ui/theme.ts` and `src/ui/palette-themes.ts` name colours, and a test enforces it.
- There are fifteen built-in themes. `themeNames` has their order in the picker and in messages.
  - `dark` (the prototype), `light`, and `terminal` are our own. `terminal` uses the 16 colours of the terminal and does not paint its background: `overlay` and `currentRow` look like the background there, so a dialog needs its border and the current row needs a cursor or a mark.
  - The twelve others are in `src/ui/palette-themes.ts`, made from the palettes of known projects, each named there with its licence and the commit it was copied from: `onedark_deep`, the default, `onedark_light`, `catppuccin_latte`, `catppuccin_mocha`, `dracula`, `gruvbox_dark`, `gruvbox_light`, `nord`, `rose_pine`, `solarized_dark`, `solarized_light` and `tokyo_night`.
  - These only use the colours of their palette, for the roles they have there. A surface that the palette has no shade for is a mix of two of its colours. Being faithful comes before contrast: `palette-themes.test.ts` has each palette, its mixes, and the least contrasts that the theme reaches, which can be below those of `dark` and `light`.
  - A new theme needs its name in `ThemeName` and `themeNames`, its colours, and its palette in the test.
  - Under the cursor, a status colour that cannot be read becomes `on_cursor` (`cursorTheme`).
- `:theme` without a name, or the action `theme.choose`, which has no default key, opens the theme picker (`src/ui/theme-picker/`, `state.themePicker`).
  - It lists the built-in themes, each with a few of its colours on its own background, and marks the one there was. It is at the bottom right and has a third of the rows at most, so that the app can be seen: the list scrolls.
  - The whole app is drawn in the theme under the cursor. `Enter` keeps it until the app closes, and says what to write in `config.toml`. No file is written.
  - The samples have the colours of `[theme]`, as the app would. When there are some, a line says that they stay.
- While there are no rows, the Results panel shows the logo in half blocks (`src/ui/logo.ts`), faded into the background of the theme and without animation. Without room for it, or with ASCII glyphs, a sentence takes its place.
- `src/ui/color-depth.ts` finds the colours of the terminal. With 16 or none, the app starts in `terminal`, unless `--theme` names another theme.
- What a terminal cannot draw is replaced in the cells of the finished frame, by `src/ui/plain-cells.ts`: no panel has to know. With `ui.glyphs = "ascii"`, each glyph becomes an ASCII character, and a test fails for a new glyph without one. Without colours, the backgrounds that mean something become reverse or underlined text.
- `StandardInput` gives Backspace for the byte of `Ctrl+H` (`08`) where a text is typed: some terminals send it for both keys, and so does the console of Windows to a program that does not ask it for sequences.
- A key that a terminal can keep, or cannot tell from another, needs a second binding. `Ctrl+i` is `Tab` without the kitty protocol, so the jump forward of the grid must have one.
- Text that would have the colour of its background, such as `muted` on `selection` in `terminal`, is drawn as plain text by `put`.
- The settings in force are in `state.settings`, and their colours in `state.theme`. Read them when they are used, not `config.settings()`, so that `:set` applies: a grid takes `state.settings.grid.windowSize`, and `liveCellRenderer` for the text of NULL.
- `changeSettings` and `setTheme` change them, and the next frame draws everything in the new colours, the components of `tui` included.
- The settings with a fixed name are defined in `src/core/setting-definitions.ts`, which `config.toml`, `:set` and `docs/config.md` follow. The names of the theme tokens come from `mapColors` in `src/ui/theme.ts`.
- The mouse is taken unless `ui.mouse` is false: clicks and the wheel, never the moves. `src/ui/mouse.ts` finds the panel under the pointer, on the screen as it was last drawn.
  - A click gives the focus to a panel. It also goes to the row of a list, to a cell of the grid, to a character of the editor, or shows a tab or a buffer. It opens nothing.
  - A click on the box of a row toggles it, and the one of the header all the loaded rows. While a range is being selected, it follows the clicks, and a click on a box ends it there.
  - A double click on a cell does what `Enter` does there, so it follows the keys of the user.
  - In a report, a click goes to a block. A double click shows it alone, and another one shows all of them again.
  - In the editor, a click drops the pending keys and the selection, as in vim, and stays in insert mode. While suggestions are shown, it only closes them.
  - The wheel moves what is in view by three rows in the panel under the pointer, which does not get the focus. The cursor only moves to stay in view. In a report, it goes to the next line of blocks, or scrolls the table that is shown alone, and it scrolls the DDL of the Structure tab.
  - Behind a dialog, the command line, or what takes the keys over the panels (the help, the value of a cell, the editor of a cell, the history, the review), a click does nothing. There, the wheel acts as three arrow keys, which a terminal sends by itself when the mouse is not taken. A feature that has a use for the mouse gives a `mouse` (`FeatureMouse`), as the theme picker does: a click and the wheel go to a theme, and a double click keeps it. A click ends a search being typed in a panel, on its match.
  - A panel or a tab says what the mouse does on its content in `mouse` (`PanelMouse`). A list that fills its place needs nothing.
- Before an editing action runs, it asks the single capability check (read-only profile, editability reason).
- `src/ui/capability.ts` holds the single check of what can be edited. Whatever changes data or queues a change goes through it.
  - An action that edits has `edits: true`. On a read-only profile the app then does not run it, says that the profile is read-only, and hides its hint.
  - `mayEdit(state, lock)` is the check itself: it returns whether to go on, and tells the user why not. An action that edits a cell or rows calls it with the `reason` that `analyzeEditability` gives when they are locked, or null. The profile comes first.
  - What edits without being such an action, such as a command (`:import`), calls `mayEdit(state)` before it does anything.
  - Editing the text of a statement is not editing data, and works on any profile. The session refuses the write when the statement runs. `app.run` shows its error in the status line, after "This profile is read-only" when it is the server that refused (`read-only`). An effect that shows an error itself takes the text from `explainError`.

### Why our own Postgres client

`pg` and `postgres` do not compile to native code with scriptc: they only run inside an embedded Node.js that needs a 98 MB library beside the binary. A hand-written client in plain TypeScript compiles fully static, and a prototype (`docs/reference/pgwire-prototype.ts`) already completed SCRAM authentication, simple and extended queries, errors, cancel and TLS as a native binary.

### Why our own TOML code

Saving must keep the comments and the order of a hand-written file. The npm package that does this (`@decimalturn/toml-patch`) does not compile without Node islands, and `smol-toml` loses comments. `src/config/toml/` reads TOML 1.0 without dates, and `patchToml` rewrites only the values that changed. A file nested more than 100 levels deep is refused with an error: on Windows, a native program that overflows its stack ends without a message.

### Native build rules

- A runtime dependency is allowed only if `npm run build` passes with Node islands forbidden. `npx tui check` is not proof: it reported both Postgres drivers as fine before the real build failed.
- TypeScript must be erasable: no enums, parameter properties or namespaces.
- No dynamic `import()` or `require` with computed names, no `eval`, no `new Function`.
- Avoid `Intl` features that need ICU data beside the executable.
- One call can bring a large part of the runtime of scriptc into the executable, which everyone downloads. The linter refuses those that were found, in `src/`: measure the executable with and without another one before allowing it in `biome.json`.
  - The keys of `node:crypto` (`publicEncrypt`, `createPrivateKey`, `sign`) bring every kind of key: 0.24 MB. The login of MySQL has its own RSA and Ed25519, in `src/engines/mysql/client/`, and that of PostgreSQL reads how a certificate is signed by itself, in `src/pg/auth/certificate.ts`.
  - `pathToFileURL`, as `URL`, brings the tables of international domain names: 0.13 MB. `new URL("./owner.ts", import.meta.url)`, given to `fork`, brings nothing: scriptc reads it when it compiles.
- Read JSON of unknown content with `jsonObjectOf` of `src/core/json.ts`, never with `value[name]` on a `Record<string, unknown>`, nor `row[index]` on a value of unknown type. When the name is only known at run time, scriptc 0.6.0 adds to the program a way to read every member of every class: 0.93 MB, for four modules that did it (TSQL-235). A name written in the source costs little. What costs is not always what a small program shows: interfaces with both classes and plain objects behind them double one, and making them all classes saved nothing in the app.
- Two TypeScript configs. `tsconfig.json` is the one scriptc reads, and scriptc applies it to the sources of our dependencies too, so it holds only options that `tui` satisfies. `tsconfig.check.json` extends it with stricter options for our own code (`noUncheckedIndexedAccess`) and is the one `npm run typecheck` uses.
- scriptc skips code that the entry does not use, so a passing build says nothing about a module that is not wired in yet. `npm run check:native` compiles every module under `src/`, used or not. `CLAUDE.md` lists what makes it fail.
- Keep a timer running while a child process runs, as `src/config/run-tool.ts` does. With scriptc 0.6.0 on macOS, the native program can miss the end of the child, and then sleeps until its next timer.
- `src/config/disk.ts` is the only module that creates, opens to write and removes files and folders. On Windows, scriptc 0.6.0 misreads a path that is not ASCII in most of the functions that do it. For such a path, the module makes the folder above the current one for the time of the call, works there under a name in ASCII, and gives the right name with `renameSync`, which reads it well. ASCII paths, macOS and Linux use the functions of `node:fs` as they are.
- `src/config/programs.ts` is the only module that starts other programs, so that none of the current folder runs in place of the one of `PATH`. Windows looks there first for a program that is given by its name, and so do Node, scriptc and `cmd.exe`. PostuiSQL is started inside repositories, and a cloned one can hold a program of any name.
  - On Windows, `findProgram` gives the path of the program in the folders of `PATH`. It passes over an entry that depends on the current folder, such as `.` or `bin`. What comes with Windows, such as PowerShell, is started by its path in `System32`.
  - The command of the external editor belongs to the user and goes to `cmd.exe` as it is. PostuiSQL sets `NoDefaultCurrentDirectoryInExePath`, which tells `cmd.exe`, and what it starts in turn, to look only in `PATH`. An editor inherits it: in its own terminal, `cmd.exe` then needs `.\tool` for a program of the current folder. An entry of `PATH` such as `.` still counts there, since the user wrote it.
  - On macOS and Linux, a name is only looked for in `PATH`. An empty or relative entry means the current folder there, for PostuiSQL as for every command of the shell. It is the choice of the user, and is left as it is.
  - `fork` starts PostuiSQL again by its full path, and looks for nothing. `test/program-search.test.ts` shows which program runs in each case, with Node and natively.
- The functions of Windows that a program calls are in `src/ui/windows-console.ffi.json`, given to scriptc for Windows only. `scripts/native-calls.ts` lists the programs built with it. In any other program, a call throws, and the console is read by scriptc.
- The smoke test runs the built binary, not the TypeScript. It also builds and runs a minimal `tui` program (`test/fixtures/tui.ts`), so a change that stops `tui` from compiling is noticed, and a program that computes the answers of each login method (`test/programs/auth.ts`), so the cryptography is proven natively. When `TEST_DATABASE_URL` is set, it also builds and runs a program that connects to that server and runs a query.

### The usage profile

`npm run build` gives scriptc a record of how often each part of PostuiSQL runs (`--profile-use`): it compiles for speed what runs much, and the rest to be small. It has nothing to do with the connection profiles.

- `npm run record:usage` makes it: it builds an instrumented executable, and works with it on a copy of the seed of each engine as a user does, then with the large table as `npm run bench` does, then with the commands. What it does is in `scripts/usage-scenarios.ts`. It needs the three development servers, and macOS or Linux, since scriptc cannot record on Windows.
- It is committed, in `usage/`, and serves every system. So a build needs no server, CI and the release have nothing to do, and the guard measures what users get. `app.profdata` has the counts. `app.blocks` lets scriptc find a function again after it changed, and names those that never ran.
- **A ticket does not record it again**, unless what it adds must be fast and no scenario does it: then it adds a few keys to the scenarios and records. Code that the profile does not know is compiled as without one: as fast, but larger. Code that it has seen idle stays small, and can be slower, until the next recording.
- Record it again before a release, and when the guard says that the size has grown more than the code. scriptc warns when more than one function in ten no longer matches. Two branches that both recorded are not merged: take either and record again.
- The session on the large table counts a thousand times. LLVM takes as hot the blocks that make 99.9999 % of all the runs, so without this weight a block that ran a few times is compiled for speed.
- `test/programs/bench.ts` and `bench-added.ts` are compiled from a copy in `dist/entries/`, in the place of `src/main.ts`: scriptc names a function after the path of its module from the entry, so anywhere else they would match nothing in the profile, and the guard would measure other code than that of the app. Any other program is compiled without it.

### The names of the sources

An executable names the source file of each function, for the stacks of errors. In the app these names start from the folder of the project: `at connect (src/pg/connection.ts:12:3)`. So the executable does not tell who built it, and has the same size in any folder.

- scriptc 0.6.0 writes absolute paths, and has no option to change them in an executable. Before TSQL-303 they were 0.33 MB of the 21.75 MB of a build in a worktree, and told the home folder of who built it.
- So `scripts/source-names.ts` builds in two halves, with `--emit-lowered` and `--from-lowered`. The first one writes what scriptc has understood of the sources. Each name is there once, and is made short. The second one makes the executable from it. This takes as long as one build.
- Only the app and the programs that measure it are built so (`isApp` of `scripts/usage.ts`). The executables of the tests keep the absolute paths.
- **These two options are for the development of scriptc, and the format of the file can change.** With a format that it does not know, the build fails and says so. The day scriptc has an option for the names, as its libraries have with `file_prefix_map`, use it and delete that module.
- `import.meta.url`, `filename` and `dirname` keep the real path, so the app does not use them. `new URL("./owner.ts", import.meta.url)`, given to `fork`, leaves none.
- `npm run smoke` and `npm run package` refuse an executable that names the folder of the project or the home folder.

### Distributed archives

`npm run package [target]` writes `dist/release/postuisql-<version>-<os>-<arch>` with the extension `.tar.gz`, or `.zip` for Windows, and its checksum in `<archive>.sha256`. The targets are `macos-arm64`, `macos-x64`, `linux-x64`, `linux-arm64` and `windows-x64`; the list is in `scripts/archive.ts`.

- An archive holds one directory, named like it, with the executable, `LICENSE` and `THIRD_PARTY_LICENSES.txt` (the licences of `tui` and of the scriptc runtime, which are part of the executable).
- Linux binaries start on glibc 2.31 (Debian 11, Ubuntu 20.04) and later, not on Alpine. They are linked with `zig`, because the C compiler of the build machine would require its own glibc. macOS binaries need macOS 14.
- Binaries are neither signed by a known developer nor notarized.
- Another target than the machine's needs `zig` and the scriptc runtime package of the target. Its binary is not run, and the script says so.

### npm packages

`npm run package [target]` also writes two packages in `dist/npm`, installs them in an empty directory and runs them. That install has an npm cache and configuration of its own, so that it cannot take a published package from those of the machine. To try them, run `npm install <path>/dist/npm/*.tgz` in another directory.

- `@postuisql/<platform>-<arch>`, with the names Node gives (`@postuisql/darwin-arm64`, `@postuisql/win32-x64`), holds the executable of one target. npm installs it on that system only.
- `@postuisql/cli` has the packages of all the targets as optional dependencies, at its own version. Its command, `postuisql`, written in `npm/postuisql.ts`, runs the executable, or the program on Node 24 when no executable is installed, as on Alpine.
- The program is in the package as JavaScript, because Node refuses to run TypeScript under `node_modules`. `tsc` only removes the types. The module that `new URL("./owner.ts", import.meta.url)` names, which starts as another process, becomes `./owner.js`: the packaging does it, and stops when that file is not in the package.
- On macOS and Linux the executable replaces the process of Node (`process.execve`, from Node 22.15), so that signals, `Ctrl+z` and exit codes need no relay. Windows cannot do it, and there the command waits for the executable.
- `tui` is bundled without its compiler. As a normal dependency it would bring scriptc, more than 400 MB.
- All are in the scope `@postuisql`, which belongs to the npm organisation `postuisql`: npm took a name of Windows without a scope for spam, and refused it.
- The `package.json` of the repository stays private: `scripts/npm-packages.ts` writes those of the packages.

### Install scripts

`install.sh` (macOS, Linux) and `install.ps1` (Windows) are run from `main` with one command, shown in the README. They find the archive of the machine in the latest final release, compare its checksum, check that the executable starts, then copy it to `~/.local/bin` or `%LOCALAPPDATA%\Programs\PostuiSQL`.

- Any failure leaves the version already installed as it was.
- They print how to add the directory to `PATH`, and never change `PATH` or a shell file themselves.
- `POSTUISQL_VERSION` chooses a version, which is the only way to a pre-release. `POSTUISQL_INSTALL_DIR` chooses the directory. `POSTUISQL_RELEASES_URL` is for a mirror, and for the tests.
- The checksum comes from the same place as the archive: it finds a damaged download, not a release replaced by someone else.
- They rely on the names of the archives and of the tags. `test/install.test.ts` runs them on archives made by `scripts/archive.ts`; the tests of `install.ps1` need PowerShell and are skipped without it.
- CI lints them with `shellcheck` and `PSScriptAnalyzer`, which `npm run verify` does not need.

### Releases

Pushing a tag such as `v1.2.3` runs `.github/workflows/release.yml`: all of CI and the five archives, then, only if every job succeeded, a GitHub release with the archives and their checksums. A tag with a suffix, such as `v1.2.3-rc.1`, makes a pre-release. Any other form is refused before the long jobs start.

- The tag decides the version of the binaries, not `package.json`, so a pre-release needs no commit. Set the same version in `package.json` before the tag of a final release, for those who run the sources. Run `npm run docs` before any tag, and commit what changed.
- `scripts/release.ts` writes the notes: the commits since the previous tag, grouped by type. Those that only change `media/`, the pictures of the README, are left out, and a feature or a fix that changes no file of the program is listed under Maintenance. So is every commit of the tickets in `internalTickets`, which prepare other engines or the tests and change nothing that a user can see. `wordings` replaces a subject that a user would not understand, and puts it first in its section. A wording can be several entries, for a commit that changes several things. The tickets in `toldAsAWhole` built a feature in steps: only their commits that have a wording are in the notes. A final release starts from the previous final one, so its notes include those of its pre-releases. To read them before publishing, create the tag locally and run `node scripts/release.ts v1.2.3`, which writes `dist/release-notes.md`.
- After the GitHub release, the npm packages are published, `@postuisql/cli` last, under the name that each archive holds. A pre-release gets the npm tag `next`, so `npx @postuisql/cli` still runs the last final version. npm tries again by itself when the registry is busy or fails; a refusal stops the job. A job that failed half-way can be run again: it skips what is already published.
- Publishing on npm needs a repository secret, `NPM_TOKEN`, which can publish new packages of the scope `@postuisql` without a one-time password. Without the secret, the job says so and succeeds. Nothing else needs a secret beyond the token GitHub gives to each run.
- A test refuses a workflow in `.github/workflows/` that the release does not wait for, except `binaries-branch.yml`, which only calls `binaries.yml`.
- The CI jobs of an engine that the app does not have yet are skipped in a release, so that they cannot stop it: see "Tests of the engines".

## Engines

PostgreSQL, MySQL, MariaDB and SQLite are the engines today. SQL Server is not planned. This section is the contract that an engine follows. **Built**: all four; the errors of a server; `Engine` with `id`, `name`, `capabilities`, `profile`, `types`, `dialect`, `describeServer`, `rowSecurity`, `buildChanges`, `buildComparison`, `readPlan` and `admin`, its registry, and PostgreSQL in it; `EngineDriver`, its registry, and the driver of PostgreSQL; the profiles, their form, the URLs and the passwords, which follow `ProfileRules`; the interface, the exports and the CLI ask `types`. `Dialect` has `lexical`, `words`, `classify`, `nesting`, what writes names, values and parameters, from `quoteIdentifier` to `ordersNulls`, `isSystemSchema`, `searchedFirst`, and what the change queue, the import and the export write, from `transaction` to `defaultRow`; everything that reads SQL receives one, and so do the filters, the sorts, the parameters and the statements that follow foreign keys. What only another engine needs, such as the comments that a server runs, comes with that engine.

PostgreSQL comes first. If another engine makes PostuiSQL worse for its users, the work on engines stops and the user is told. "Worse" is what the two guards measure, `npm run guard` (size, speed, memory) and `npm run guard:tests` (tests, screens, keys, commands, messages), against `v0.1.0`.

### Where the boundary is

- **At the services, not at fragments of SQL.** `ConnectionService`, `CatalogService` and `DataService` stay as they are, and each engine has its own implementation of them. PostgreSQL keeps all of its own: portals, windows chosen from `EXPLAIN`, the read-only guard, `RETURNING *`.
- **No lowest common denominator.** Nothing that PostgreSQL does is removed or slowed down because another engine cannot do it. There is no base class: engines share helper functions, such as the cache of windows, the order of the queue or the rows of an import, and call them when they fit.
- **The interface asks what an engine can do, never which one it is.** `src/ui`, `src/cli`, `src/sql`, `src/db` and `src/io` compare no engine name, no type number and no error code of a server.
- **A test keeps it closed.** `test/boundary.test.ts` reads the code of these five folders, without their comments and their tests, with the rules of `test/helpers/boundary.ts`. It refuses:
  - an import of `src/pg`, of a file of an engine, of a driver, or of what is made for the tests. `src/ui` and `src/cli` can import `src/engines/index.ts`, and the three others nothing of `src/engines`;
  - the name of any engine, in a text or in the name of a variable, and what only PostgreSQL has, such as `pg_catalog`, `PGPASSWORD` or `libpq`. Only the help and the guide of the command line can, in the phrases that the test lists;
  - a SQLSTATE, and a choice made from the `code` of an error. Showing it is fine, and so are the codes of Node, such as `EPIPE`;
  - the number of a type: in a `Set` or a `Map`, beside something named `oid`, given to a question of the registry, or anywhere from 1042 (`char(n)`) on.

An engine has two parts, in `src/engines/<name>/`:

| File | Exports | Used by |
| --- | --- | --- |
| `<name>.engine.ts` | `<name>Engine`, an `Engine`: names, capabilities, dialect, types, SQL of the queue, plans. Opens no connection by itself | the UI and the CLI |
| `<name>.driver.ts` | `create<Name>Driver({ warn })`, an `EngineDriver`: the three services, and where a password can be | `src/services.ts` only |

`src/pg` stays where it is, as the client of the PostgreSQL protocol. What is only PostgreSQL in `src/db` and `src/sql` moves to `src/engines/postgresql/`.

### The contract

The types go in `src/core/engine.ts`, and those of the dialect in `src/core/dialect.ts`, with those they name (`ChangeSet`, `ReadPlan`, `Codec`, `Classification`...), because `core` imports nothing of ours.

```ts
interface Engine {
  readonly id: string // "postgresql", "mysql", "mariadb", "sqlite"
  readonly name: string // "PostgreSQL", for messages
  readonly capabilities: Capabilities
  readonly profile: ProfileRules
  readonly dialect: Dialect
  readonly types: (definitions: readonly TypeDefinition[]) => TypeRegistry
  readonly describeServer: (server: ServerInfo) => string // "PostgreSQL 18.1"
  readonly rowSecurity: RowSecurityTexts | null // how policies are told, null without policies
  readonly buildChanges: (changes: readonly Change[], catalog: ChangeCatalog) => ChangeSet
  readonly buildComparison: (statement: ChangeStatement, catalog: ChangeCatalog) => ComparisonQuery // why it matched no row
  readonly readPlan: (connection: Connection, sql: string, options: ReadPlanOptions) => Promise<ReadPlan>
  readonly admin: AdminRules // sizes, roles and grants: see "Admin screens"
  readonly structure: StructureRules | null // see "Changing tables", null without forms for it
}

interface EngineDriver {
  readonly id: string
  readonly connections: ConnectionService
  readonly catalog: CatalogService
  readonly data: DataService
  /** Where the engine looks after the keychain: PGPASSWORD and pgpass for PostgreSQL. */
  readonly findPassword: (target: ConnectionTarget) => Promise<FoundPassword | null>
}

interface Capabilities {
  readonly schemas: boolean // false: names are written without a schema
  readonly databases: boolean // whether `:db` can go to another database of the server
  readonly readOnly: boolean // whether the engine itself can refuse every write
  readonly explain: "plan" | "measure-reads" | "measure" // what `:explain` can run
  readonly enforcesSizes: boolean // whether `varchar(3)` refuses a longer text: an import checks it first
}

interface ProfileRules {
  readonly fields: readonly ProfileField[] // host, port, database, user, password, sslMode, channelBinding, ssh, or path
  readonly defaultPort: number | null
  readonly urlSchemes: readonly string[] // "postgres", "postgresql"
  readonly files: FileRules | null // how a path is read, for an engine whose databases are files
  readonly readUrl: (url: string, system?: System, directory?: string) => UnsavedServer // to connect: PG* variables included
  readonly readUrlFields: (url: string, user: string) => UrlFields // to fill the form: only what the URL says
  readonly passwordHelp: string // what the CLI says when it has no password
  readonly passwordElsewhere: string // what to do when the keychain cannot keep it: "set PGPASSWORD"
  readonly passwordPlace: (source: EnginePasswordSource) => string // "PGPASSWORD", "the pgpass file"
}

interface Dialect {
  readonly lexical: LexicalRules // comments, strings, quoted names, parameters, keywords
  readonly words: DialectWords // reserved words, those of the completion and of the formatter, what precedes a password
  readonly classify: (words: string[]) => Classification // kind, risks, whether it writes
  readonly nesting: (words: string[], depth: number) => number // parts where a semicolon ends nothing
  readonly quoteIdentifier: (name: string) => string
  readonly foldIdentifier: (name: string) => string
  readonly ignoresNameCase: boolean // whether a name finds `Orders` whatever its case, even in quotes
  readonly relationName: (relation: RelationRef) => string
  readonly literal: (value: Value, typeOid: number, use: "condition" | "change" | "export") => string
  readonly asText: (expression: string, longest: number | null) => string // a::text, LEFT(CAST(a AS CHAR), 200)
  readonly matches: (expression: string, placeholder: string) => string // a pattern, whatever the case
  readonly placeholder: (index: number) => string // $1, ?
  readonly repeatsPlaceholders: boolean // true for `?`: a parameter used twice is sent twice
  readonly ordersNulls: boolean // whether NULLS FIRST and NULLS LAST exist
  readonly booleans: readonly [no: string, yes: string] // how FALSE and TRUE are read back: f and t, 0 and 1
  readonly isSystemSchema: (schema: string) => boolean
  readonly searchedFirst: readonly string[] // schemas searched before the path: pg_catalog
  readonly transaction: { readonly begin: string; readonly commit: string; readonly rollback: string }
  readonly commits: (kind: StatementKind, text: string) => boolean // ends the transaction without being COMMIT
  readonly identityOverride: string // OVERRIDING SYSTEM VALUE, or nothing
  readonly defaultRow: string // DEFAULT VALUES, () VALUES ()
}

interface TypeRegistry {
  readonly codec: (oid: number) => Codec // kind, editor, check and suggestions of a value
  readonly oid: (name: string) => number | null
  readonly operators: (oid: number) => readonly FilterOperator[]
  readonly isOrdered: (oid: number) => boolean
  readonly labels: (oid: number) => readonly string[] | null // of an enum, not of a domain over it
  readonly output: (oid: number) => "boolean" | "whole-number" | "number" | "json" | "text"
  readonly elementOid: (oid: number) => number | null // of an array
  readonly nameOf: (field: Field) => string // "numeric(10,2)"
  readonly textUse: (column: Column) => "plain" | "special" | null // plain: the type that names are written in
  readonly lockOf: (oid: number, value: string) => string | null // why a value that was read cannot be written back
}
```

A capability is added when the interface has something to hide or to say differently, not to describe an engine. What an engine simply has none of needs no capability: without policies, `Relation.rowSecurity` is empty and the Structure tab has no such section, as today. An engine that has some says how they are written in `Engine.rowSecurity`.

#### Connection

- `Connection` does not change: `query`, `execute`, `openPortal`, `transaction`, `cancel`. An engine without portals gives one that reads page by page in its own way.
- The text of a value has one form for every engine, that of PostgreSQL today: `t` and `f` for a boolean, `\x` and hexadecimal digits for bytes, `2026-12-31 10:00:00` for a date and time. A driver converts what its server sends. This is why the grid, the charts and the exports need no engine.
- `typeOid`, `tableOid`, `columnNumber`, `Relation.oid` and `Column.number` keep their names. They are numbers that only the engine understands: PostgreSQL has its own, another engine gives numbers to its types, tables and columns that do not change while the program runs, the same in the fields of a result and in the catalog. `0` means "computed", which locks the cell. A filter must not lock what was editable: MariaDB loses the table of a column under `SELECT * FROM (...) AS q`, and its driver has to find it another way.
- Errors of a server are `ServerError`, with the message, code, detail, hint, position and `where`, the functions that were running, and the schema, table, column and constraint it is about when the server tells them. The report of a failed queue (`ApplyFailure`) reads those, whatever the engine. `PgError` extends it. `problem` says what the code means: `read-only`, `login`, `wrong-password`, `cancelled`, `permission`, `constraint`, `value`, `locked` or `other`. `locked` is a wait for another session that lasted too long: only PostgreSQL gives it yet. The interface reads `problem`; the code is only shown. MySQL and MariaDB give no position. A statement that we cancelled counts as cancelled whatever the server answers, as MySQL can end it without an error. The exception is one that may write and went to its end: what it did stays done, so it is told as done, and the statements after it do not run.
- A driver that must send the password itself, readable by the server, does it only when the certificate was checked or the user accepts it. PostgreSQL keeps the rule of libpq, in "Product decisions".
- What a client needs besides its protocol is in `src/core/`, for all of them: the turns of the calls (`turns.ts`), the signal, the limit of time and the cancelling of a request (`requests.ts`), and connecting again after a drop (`lasting.ts`).
- MySQL and MariaDB share one client, `src/engines/mysql/client/`, which the engine of MariaDB imports. Its `openConnection` gives a `Connection` to MySQL 5.7 and MariaDB 10.2 or later. It receives the dialect, which is never guessed: with the one of another server, a comment that runs could pass for a comment. So the product is read in the first message of the server, and the other one is refused before anything is sent to it, with the `engine` to write.
  - After the login, the session uses `utf8mb4` and drops from `sql_mode` what changes how SQL is read: `ANSI_QUOTES`, `NO_BACKSLASH_ESCAPES`, and the modes that bring them. The rest stays as the server has it. `statementTimeoutMs` is `max_execution_time` on MySQL, for the queries only, and `max_statement_time` on MariaDB.
  - Statements are sent one by one, and the client never says that it can send several: a text that we split wrongly is refused by the server.
  - A statement with values is prepared, and its values are sent apart, as texts that the server converts. MySQL 8 tells the types of the parameters, and a whole number, a number or a date that cannot be one is a `RefusedError` before anything runs. MariaDB, and MySQL before 8.0.22, do not tell them: they read `abc` as `0` in `WHERE id = ?`, and can delete the row 0 without a word. The client then finds the column that each value is compared with or written to, and asks for its type by preparing a query of it, which never runs. It knows a plain column beside `=`, `<`, `IN`, `BETWEEN` and the like, in a statement whose tables are clear. Anything else, such as an expression, a query inside another or an `INSERT`, is left to the server.
  - The numbers of the types are in `type-numbers.ts` of `src/engines/mysql/`: the codes of the protocol, with others for what shares a code, such as bytes and texts, or numbers with and without a sign. Each list of labels of an `ENUM` or a `SET` has its own number. A result does not tell the labels: the catalog calls `declareColumn` for each column that it reads, and the results then have them.
  - `TINYINT(1)` is a boolean, as `BOOLEAN` creates it. It can hold another number, which is shown and can be typed as it is.
  - A `FLOAT` is read with the fewest digits that give the same one. In a plain `query`, the server writes only 6 of them: what is edited must come from a portal or from `execute`. The dates that no longer can be written, such as `0000-00-00`, are read and found as they are.
  - `lockOf` locks a text with U+FFFD. It stands for the halves of surrogate pairs that MariaDB stores in UTF-8 and both servers in UCS-2, and for codes that have no character, such as one of TIS-620. Written back, the value would be lost. A text that really holds that character is locked too. The JSON of MySQL is checked by the server, so the character is the real one there; it is locked when it holds binary data, which would become a text.
  - Some values change without a sign when they are written back, and are not locked: a character that Unicode does not have is read as `?`, a `DATE` inside a JSON of MySQL becomes a string, and a `TIMESTAMP` in the hour that comes twice, at the end of summer time, becomes the first of the two.
  - MySQL and MariaDB have no type that a user defines, so their registries do not depend on the connection: `mysqlTypes` and `mariadbTypes`. JSON is a type for MySQL and a text for MariaDB, and only MariaDB has `UUID`, `INET4` and `INET6`.
  - A statement is stopped with `KILL QUERY` from a second session, which has the same account and the same encryption. It first checks that it is on the same server, by its name, port and numbers, since another one behind the same address would stop the statement of somebody else.
  - A portal leaves the rows of a query on the server, in a cursor that only reads. The server makes the whole result first, in a temporary table. The rows of `SHOW`, `CALL` or `INSERT ... RETURNING` come all at once and are paged in memory.
  - The table and the column that a value is from are those of the answer to `PREPARE`, or of a plain `query`. Once the rows are in a cursor, the servers describe their temporary table: `boss AS name` would be the column `name`. What comes from a query inside another one is described wrongly in any case: MariaDB gives the alias, such as `q`, and MySQL the new name of a column. `client/sources.ts` reads which names stand for a query, and locks their columns. When the whole statement only filters, sorts or cuts a query, as our filters do, the server is asked about the query inside, without running it. The columns of a procedure are locked: it does not show its joins.
  - These servers send no command tag: it is made from the text. The warnings of a statement are read with `SHOW WARNINGS`, when the server counts some. A procedure that gives several results shows the first one, with a notice.
  - Many statements commit what came before them. In `transaction`, those that we can read, such as `CREATE TABLE`, `LOCK TABLES` or `SET autocommit`, are refused before anything runs, temporary tables excepted. For the others, such as a procedure with a `COMMIT`, the state that the server gives after each statement makes the transaction fail. After an error, nothing else of the transaction is sent, since a deadlock ends it and the server would then write each statement at once.
  - `transaction` with `readOnly` uses `START TRANSACTION READ ONLY`, and refuses what could end it and then write: procedures, `EXECUTE`, and what we cannot read. This is not the promise of a read-only profile below, on which the same transaction is an XA one.
- **The rows of MySQL and MariaDB** are read by `src/engines/mysql/datasource.ts`, a window at a time, with the statements of `window-sql.ts`. Each engine has a `createDataService`, in the `data.ts` of its folder.
  - The servers promise no order between rows that a sort finds equal, and change it with the `LIMIT`. When a query only reads plain columns of one table, its rows are also sorted by the primary key, which `SHOW KEYS` gives. A window far in the table then finds its keys first and joins their rows: the last ones of 1,000,000 come in 0.1 s on MySQL, instead of 0.2 s. With conditions and no sort, the order is left to the server, since the key could be a far slower way to find the rows.
  - Any other query is read with a `LIMIT` after it, or, when `EXPLAIN` shows that the server sorts, sorted whole for each window. An export then reads the query in that same order.
  - A query with a `LIMIT` of its own goes inside another one: in parentheses, MySQL forgets the first `LIMIT` when a second one follows. Two columns with the same name are refused there, so the columns get names of ours, in a `WITH`. MySQL 5.7 has none: such a query is refused when it is counted or read further.
  - `EXPLAIN` also gives the guess of the count, for one table only, and never when conditions are checked without an index: the server knows nothing of them then.
  - Stopping a window, a count or an export does not break the transaction that is open. As it takes a second session, a window that nobody waits for any more is only stopped after 100 ms.
  - `execute` and portals receive their rows in binary: as a text, these servers leave out the last digits of a `FLOAT`. `query` still receives texts.
- Its rule for the password itself: some accounts need it (`mysql_clear_password`, `sha256_password`, and `caching_sha2_password` until the server has seen it once). It is sent when the certificate proves which server answers: `verify-full`, or a checked certificate with an `sslrootcert` file. The authorities of the system sign the certificate of anybody, so `verify-ca` with them proves nothing. Otherwise the login is refused, unless the profile has `allow_cleartext_password = true`. It is `allowCleartextPassword` in the target, absent unless it is true, "Cleartext password" in the form, and `allow_cleartext_password=true` in a URL. An RSA key that the server sends without TLS changes nothing, since whoever answers can send one.
- The client never says that it can send local files, and closes the connection when a server asks for one.
- Every value goes to the server as a bound parameter, in every engine.

**Read-only.** `readOnly: true` promises that the engine refuses every write, whatever is typed, functions and several statements included. Our reading of the SQL is only a second lock, as it is for PostgreSQL. An engine that cannot promise it refuses to open a profile with `read_only = true`, and says why: it never pretends. As `query` without `--write`, reports and `snippets run` rely on the same promise, they refuse too (`4`). An engine that would be left like this is hardly worth adding: the spikes answer this first (TSQL-147 for SQLite, TSQL-148 for MySQL and MariaDB).

**Read-only on MySQL and MariaDB.** A read-only transaction is not enough there: a typed `SET` or a procedure lifts it. An XA transaction can only be left with its id, so each statement runs in one (`src/engines/mysql/client/xa.ts`), which only reads and is rolled back after it.

- The id is drawn for each transaction: one for each statement, or one for all those between `BEGIN` and `COMMIT`. It is never shown, logged or put in an error, and the text of an error about it is ours, since a server quotes what it cannot read.
- The server refuses a write with `1792`, and with `1399` what would end the transaction, such as `CREATE TABLE`, `COMMIT` in a procedure or `LOCK TABLES`. The client gives the second one a sentence of its own. Both are `read-only` problems.
- `BEGIN`, `COMMIT` and `ROLLBACK` are done by the client, because the server refuses them there. Rows are seen as they were at the first query of the transaction, also after `WITH CONSISTENT SNAPSHOT`. `SAVEPOINT` goes to the server.
- Before each statement, the client sets again that transactions only read, and what decides where a string ends: the character set of the client, and `sql_mode` without the modes that change it. Otherwise a statement could change how the next one is read, and hide `INTO OUTFILE` from us. This and the transaction cost four more round trips.
- What the transaction does not protect is refused when it is typed (`read-only.ts`), and nothing of the text it is in runs: `XA`, `SET GLOBAL`, `SET PERSIST`, `INTO OUTFILE`, `INTO DUMPFILE`, and the commands that change the server or its replication, such as `SHUTDOWN` or `START SLAVE`. So are `PREPARE`, `EXECUTE` and `BEGIN NOT ATOMIC`, which can run what we cannot read, and what would lift the protection, such as `SET SESSION TRANSACTION READ WRITE`.
- When it connects, the client checks that the server holds: it opens an XA transaction and sends `COMMIT`, which must be refused. A server or a proxy without XA does not open a read-only profile, and the error says to use an account that can only read.
- When a statement ended the transaction all the same, the client says that data may have changed, closes the session, and runs nothing more in it.
- **Limits.** We cannot read a procedure or a function. With an account that has the privileges, one can still change the server, not the tables: its settings (`SET GLOBAL`), its files (`INTO OUTFILE`), its replication on MariaDB (`CHANGE MASTER`, `START SLAVE`, which then brings rows from elsewhere), or stop it. On MariaDB, a procedure that is given our id can end the transaction and write. We give it to nobody, but a server told to record statements in `performance_schema`, which it does not do by default, shows it there: a procedure written for this then writes, and the client says so afterwards. MySQL refuses to run `XA` from a string, which a procedure would need. `read-only.int.test.ts` tries these ways on four versions. An account that can only read has none of these limits.

**SQLite** has its connection, `createConnectionService` of `src/engines/sqlite/service.ts`.

- The file is open in a process of its own, for each connection, started by `connect` and by nothing else. `node:sqlite` blocks the process that calls it: in ours, a long statement would stop the interface. The executable starts itself again (`fork` of `owner.ts`), and Node starts the same module.
- The process answers one question at a time. An answer holds at most 5,000 rows and about a million characters, so that reading it never delays a frame: a statement of 10 s pauses the program for about 30 ms at most.
- A statement runs to its end before its first rows arrive: stopped half-way, it would keep the file locked. With `query` and `execute`, the rows wait in the memory of the process. What reads a large table asks for windows, or opens a portal.
- A portal puts the rows of a query in a temporary table, `temp.postuisql_waiting_rows`, and reads its pages there: a million rows take about 100 ms to write and never fill the memory. The table is dropped after the last page, or when the portal is closed.
  - Its columns have no type, so each value keeps its class. One of them is `NOT NULL`, which makes SQLite able to undo that statement alone: when the disk is full, the transaction of the user stays as it was, and the error says that there is no room for the temporary file.
  - `PortalOptions.maxRows` says how many rows will be read at most, and SQLite then looks for no more. `query --limit` and the reports give it. The other engines, which stop a portal on the way, ignore it.
  - After `PRAGMA query_only = ON`, no temporary table can be made, and the rows wait in memory. So do those of `INSERT ... RETURNING` and of a `PRAGMA`, which cannot be part of another statement.
  - What `changes()` and `last_insert_rowid()` say after an export is about this table.
- To stop a statement is to end its process, which takes a few milliseconds: SQLite gives no other way here. The file is opened again at once, because a change that was half written is undone by the next connection that can write. The error and `Connection.warnings` say what is lost: the open transaction, the temporary tables, the attached files and the settings made with `PRAGMA`. When nothing is lost, nothing is said.
- So a request that is given up does not always stop its statement (`src/engines/sqlite/datasource.ts`). Who asked is told at once, and:
  - For a window or a count, the statement is stopped after 100 ms, and never when the session has something to lose. It then goes to its end, and what comes next waits for it.
  - For a statement that the user stops, or an export, it is stopped at once, unless a transaction is open.
  - Once the rows of an export are written, closing its portal is enough.
- The path is the `database` of the target. A file that is missing is refused, never created. Each reason not to open one has its sentence: missing, a folder, not a database, locked by another program for 5 s, or left in the middle of a change by a crash, which a read-only connection cannot undo.
- What only reads, a read-only profile or a transaction with `readOnly`, has a connection that SQLite opens to read, with no room to attach a file (`limits: { attach: 0 }`). Both are needed: `VACUUM INTO` attaches the file that it writes, and creates it through a connection that is only open to read. SQL can change neither. So nothing reads the statements to refuse them: SQLite does, whatever is typed. `src/engines/sqlite/read-only.ts` has it.
  - A read-only profile therefore has no `ATTACH`. Temporary tables stay possible: they are not in the file.
  - Node ignores that limit before 24.15, without a word. So each such connection first tries to attach a database in memory. When that works, it is refused with a `RefusedError` that says which version to install: a read-only profile, a report, and `query` without `--write`, which ends with `4`. `reports run` marks each block as failed and ends with `1`, as for any block. The executable has its own SQLite, which knows the limit.
  - To read a file in WAL mode, SQLite creates two files beside it, which end with `-wal` and `-shm`, and a read-only connection leaves them there. It creates nothing else, and changes no byte of the file, nor of a `-wal` that was there.
  - When it can neither open nor create them, as in a folder that cannot be written, the file cannot be opened, and has its own sentence. It can be read there when both are already there.
- `SqliteConnection.executeAll` runs a list of statements in one transaction with one message: 1,000 updates by key take about 5 ms. `sqliteConnectionOf` gives it from a `Connection`. When the process is lost on the way, the error says that the list may have been written.
- SQLite knows its tables, columns and types by their names. `SqliteConnection.numbers` numbers them: the catalog must ask it, so that the fields of a result name the same ones.
- SQLite gives the table behind a column, even through a view, where two columns of one table can be of two rows. So `src/engines/sqlite/sources.ts` notes what each statement reads while it is prepared (`setAuthorizer`): a column that was read through a view is one of the view, or counts as computed when the view cannot be told. The number of a row (`rowid`) has its own column number, and is told from a column that has this name. Node cannot note it before 24.10: what could be wrong then counts as computed.
- The process never outlives ours, whatever it does: it ends when the connection is closed, when we exit, when a signal stops us, and by itself when we disappear. After `kill -9` of ours, it first ends the statement that it runs.
- `Ctrl+c` in a terminal reaches both processes. Ours decides, as the other ignores it unless a statement runs. During a statement, the other can be stopped first: we then wait 250 ms for the signal to reach us before the statement fails, so that the program ends by the signal and prints no error.
- On Windows we only listen to `Ctrl+c`, the one of these signals that exists there. scriptc 0.6.0 refuses to listen to `SIGHUP`, and the system itself ends every program of a console that is closed.

**The values of SQLite** have a class each (integer, real, text, blob), whatever their column declares. `src/engines/sqlite/values.ts` says how a class becomes a text and back, and `types.ts` is its `TypeRegistry`.

- An integer is `42`, a real always has a point or an exponent (`3.0`, `1e+21`), and bytes are `\x00ff`. The text of a value and the type of its column give the class back: in a column of text, everything is text; elsewhere, what is written as one of the three others is one.
- The number of a type (`typeNumbers`) tells its affinity. `numbers.type(declared)` gives it, and nothing else may: 0 is a column without a type, or declared as `ANY`. A computed column has the type of the values that it holds, when they all have the same.
- `42` kept as text in a column without a type, or bytes in a column of text, look like a value of another class. The type of that column then has `heldOtherwise`, in that result only, and the cells that can be mistaken are locked. Without the lock, such a value is still never overwritten: the comparison with what was read finds no row.
- `node:sqlite` puts U+FFFD in place of the bytes of a text that are not UTF-8, and does not say so. Every text with that character is therefore locked, one that really holds it included. A lock also covers the cells of a row whose key has such a value, its deletion and its copy (`src/ui/queue/value-lock.ts`).
- What writes values gives the type of each parameter (`ListedStatement.paramTypes`), so that it is bound as its class. A parameter of the user is a text, which a column of numbers converts. Where no column does, it has to be written: `HAVING count(*) > CAST(:least AS INTEGER)`.
- A codec writes a number as SQLite gives it back (`007` in an `INTEGER` is `7`), and refuses what SQLite would change without a word: an integer of more than 64 bits, a text in a column of numbers. `true` and `false` are `1` and `0` in a `BOOLEAN`, which is only a name for SQLite. Dates have no format of their own, so they are not checked.
- The type of a computed column, and `heldOtherwise`, come from the first page of an export or the first window of a result. In a column without a type, a text such as `42` that only comes later is exported as a number in JSON and SQL.

**The rows of SQLite** are read and written by `createDataService` of `src/engines/sqlite/data.ts`.

- `openDataSource` runs the statement again for each window, inside `SELECT * FROM (...) LIMIT n OFFSET m`. SQLite gives equal rows in the same order each time, so the windows follow each other like the whole result. The last rows of a million arrive in about 10 ms, and in less than a second when a sort has no index.
- The names, the tables and the errors are those of the statement alone: inside another, SQLite renames the second `id` to `id:1`.
- There is no estimate of a count: it is null until the rows are counted or the end is seen.
- An export is refused when the columns are no longer those that were read.
- The windows that are kept and shared are in `src/db/shared-windows.ts`, and the rows of a statement that runs once in `src/db/kept-rows.ts`. PostgreSQL uses both.
- An import (`import.ts`) writes each value with `Codec.encode` first, since SQLite would keep `12,5` as a text in a column of numbers. Its rows go by 1,000 in one transaction, one `INSERT` each, so the row that fails is known at once, with no second search. A foreign key that is only checked at the end is about all of them. It can be cancelled between two groups, and the session goes on.

#### Dialect

- `src/sql` keeps one tokenizer, one formatter, one completion and one rewriter, which take the dialect. This costs nothing that can be measured: on 5,000 lines, the native tokenizer takes 7 ms with its rules in an object, and 7 ms today.
- A dialect is always given, never defaulted. A forgotten one would classify a statement with the rules of PostgreSQL, and miss a risk.
- The rules know the comments that a server runs (`executedComment`), `/*! ... */` for MySQL and MariaDB and `/*M! ... */` for MariaDB alone: they are read as code, or a write could hide in one. `classify` receives their marks. One with a version, such as `/*!50001 ... */`, only runs on some servers, so what the statement does with it and without it both count. A filter goes around a query that has one, and never inside.
- `DELIMITER $$` is a command of the client of MySQL, not of its server, that people paste with their procedures. It is read as a comment, and what it chooses ends the statements from there on (`delimiterCommand`). A text with such a command or such a comment is read whole at each key: one character can change all that follows. Any other is read around the edit, as before.
- A statement that holds others, such as `CREATE PROCEDURE`, is left as it was written by the formatter of a dialect whose `keepsBodies` is true.
- `looserThanAnd` has the operators that need parentheses before a filter is added beside them: `a || b` is `a OR b` for MySQL.
- MySQL and MariaDB are two dialects, `mysqlDialect` and `mariadbDialect`, which `createDialect` of `src/engines/mysql/` makes from what differs: their words, `/*M! */`, `$$` and whether JSON is a type. Their rules are right for a `sql_mode` without `ANSI_QUOTES` and `NO_BACKSLASH_ESCAPES`, which their connections must ask for. No engine has them yet, so nothing of them shows.
- Without a connection, the dialect is that of the profile that is chosen, or else of PostgreSQL. A snippet has no engine: it runs on the connection there is. Its `-- @` header is read without a dialect.
- The editor follows the engine of the connection: `Highlighter` reads the text again when its id changes. `src/ui/engine.ts` gives the engine and the dialect of the interface.
- With `?`, the values are sent in the order in which the parameters are written, and `:since` used twice is sent twice. It is asked once. A client that refuses a value starts its message with `$1: `, `$2: `... in every dialect: the number of the value, which the interface replaces by its name.
- `literal` is told what the value is for, because the same text is not safe everywhere. In a `change`, it must mean what the parameter means: PostgreSQL writes `'0.1'` for a `real` or a `double precision`. In an `export`, it is assigned to a column of its type, so `0.1` is enough, but `-0` keeps its quotes. In a `condition`, the user reads and edits it. A condition that is written with it is read back with the strings and the names of the same dialect.
- `quoteIdentifier` writes what is shown or sent. What only has to be the same for the same table, such as the id of a line, uses `relationKey` of `src/db`, whatever the engine.
- The history refuses statements that hold a password. The dialect says which words come before one, such as `PASSWORD` or `IDENTIFIED BY`.
- `src/sql` knows the grammar that engines share, such as the clauses of a query. The lists of words are the engine's: what the completion offers after each clause and its functions (`words.completion`), and what the formatter writes in its own way (`words.format`), such as the operators without a left side. A name that starts with a quote is completed with the same quote.
- Paging is not in the dialect: windows are the work of the driver.
- An engine with a fixed list of operators gives a pattern for one (`LexicalRules.operator`), so that `a!=-1` is `a != -1`. For PostgreSQL, which lets users create operators, any run of their characters is one. What a named parameter starts with is the engine's too (`namedParameter`). A name opened by `[` is closed by `]`.

**SQLite** has its dialect, in `src/engines/sqlite/dialect.ts`.

- `:name`, `@name` and `$name` are the same parameter when they have the same name, and are sent as `?1`. A `?` or a `?1` that is typed cannot be given a value, like `$1` for PostgreSQL.
- SQLite only runs the first statement of a text, so the split is ours. The body of a trigger goes from its `BEGIN` to an `END` that follows a semicolon: cut, its statements would run on their own.
- A name is found whatever its case, and keeps the one it was created with. Names are always written with their schema (`main.orders`), since a temporary table hides the one of the file.

| Statement | Writes | Asks first |
| --- | --- | --- |
| `REPLACE INTO`, `INSERT OR REPLACE`, `UPDATE OR REPLACE` | yes | yes: it deletes the rows that have the same key |
| `PRAGMA` that reads, such as `table_info(orders)` | no | no |
| `PRAGMA` with a value for the connection, such as `foreign_keys` | no, as `SET` | only `synchronous = OFF` and `writable_schema = ON`, with which the file can be corrupted |
| `PRAGMA` with a value for the file, or that is a command, such as `user_version = 3` or `optimize` | yes | only `journal_mode = OFF` or `MEMORY`, and `schema_version`, for the same reason |
| `ATTACH` | yes: it creates a file that is missing | no: nothing is lost |
| `VACUUM INTO` | yes: it writes another file | no: SQLite refuses a file that is there |
| `EXPLAIN PRAGMA` | as the `PRAGMA` | as the `PRAGMA`: SQLite applies some settings when it only reads the statement |

#### Catalog

| | PostgreSQL | MySQL, MariaDB | SQLite |
| --- | --- | --- | --- |
| `schema` of a relation | schema | database | `main`, `temp` or an attached file |
| `searchPath` | that of the session | the current database | `temp` when it is used, `main`, then the attached files |
| `:db` | another connection | none: databases are listed as schemas | none |
| Kinds of relation | five | table, view | table, view |
| Enum labels | types of the catalog | in the type of the column | none |

Which schemas belong to the system is a question to the dialect (`isSystemSchema`), which the completion asks. The catalog also marks them (`Schema.system`), for the sidebar, the editing and `withoutSystemSchemas`: the server of PostgreSQL says it with the rest, and a test checks that both agree. The DDL and the detail of a relation come from its driver: a server that prints them (`SHOW CREATE TABLE`, `sqlite_schema`) is asked, and PostgreSQL still writes its own from its catalog.

**SQLite** has its catalog, `createCatalogService` of `src/engines/sqlite/catalog.ts`.

- It reads `sqlite_schema` and the PRAGMA functions. What no PRAGMA tells is read in the stored statements, by `definition.ts`: the names of the constraints, the checks, the expressions of an index, its `WHERE` (`Index.condition`) and the table of a temporary trigger.
- The DDL is what `sqlite_schema` keeps, as it is: a name has no schema there, and a temporary table does not say that it is one.
- The tables of SQLite itself (`sqlite_...`) and those where a virtual table stores its rows are not listed, nor are the hidden columns of a virtual table. Everything that is virtual is a `table`. `CatalogSnapshot.unlisted` has the numbers of the tables left out, so that a locked cell of one says whose it is instead of asking to refresh the schema.
- A key that is the number of the row (`INTEGER PRIMARY KEY`) is an identity `by-default`, and is never NULL. Any other primary key can be NULL, unless the table is `STRICT` or `WITHOUT ROWID`, or the column says `NOT NULL`.
- A constraint without a name has the one that SQLite gives: that of its index, its condition for a check, or `foreign key 0` with the number of `PRAGMA foreign_key_list`. A key that is the number of the row is `primary key`.
- A foreign key can point to a table that is missing: it is kept as it is written, without columns when it names none.
- A view that SQLite no longer understands, because its table is gone, and a virtual table whose module is missing are listed without columns. The others are not affected.
- The count of rows is the one of `ANALYZE`, and is not known before.
- `Relation.rowNumber` is `rowid` for a table without a primary key. A table `WITHOUT ROWID` has a key, a virtual table numbers its rows as it wants, and in a table with a column named `rowid` the name means that column: these have none.

**MySQL and MariaDB** share their catalog, in `src/engines/mysql/` (`create-catalog.ts`): each has a `createCatalogService`, in the `catalog.ts` of its folder.

- It reads `information_schema`, whole: a schema is a database, and those that the account may see are all listed, with those of the system. The rows are put together by our code, because MariaDB compares the names there without their case. A snapshot of a thousand tables takes about 0.1 s.
- Both servers give the same model of the same tables. A type is written as MySQL 8 does, without the widths that only say how a number is shown, and `tinyint(1)` is `boolean`. A default is SQL, such as `'EUR'`, `0` or `CURRENT_TIMESTAMP`. `RESTRICT` and `NO ACTION` mean the same there, and both are `no-action`. Only the names of the checks differ, since the servers choose them, and the SQL of what one of them rewrites.
- JSON is a `longtext` with a check for MariaDB. The catalog shows `json` and leaves that check out. An account that can read single tables, and not the whole database, does not see the checks: its JSON columns are then `longtext`.
- An index has the name that the server gives, and is written with the length of a prefix, `DESC`, `INVISIBLE` or `IGNORED`. A unique index on an expression is not a key. Every foreign key has an index, which the server adds.
- The DDL is `SHOW CREATE TABLE`, then `SHOW CREATE TRIGGER` for each trigger, in the order that they run. A trigger with semicolons is between two `DELIMITER` commands, which our editor and the programs of the servers read. `ON UPDATE CURRENT_TIMESTAMP` is only there, since the model has no place for it.
- The count of rows is that of the statistics of InnoDB, and is not known while it is 0: a table that was just filled can say so. The session of MySQL asks for the count of the moment (`information_schema_stats_expiry`), which is up to a day old otherwise.
- The servers keep an emoji in a label of an `ENUM` or a `SET` as `?`, in their own statements too. When a label has a `?`, the labels are not offered, so that none is wrong.
- Sequences and temporary tables are not listed. A view whose table is gone has no columns. An account without the privilege `TRIGGER` sees no trigger.

#### Change queue

- Merging changes, their order and the report of a conflict are shared, in `src/db/changeset.ts` and `src/db/apply.ts`. `buildChanges` calls the first with a function that writes one row, and `render` of `src/db/change-parts.ts` makes what is sent and what is shown from the same parts. `buildComparison` writes the query that tells which columns changed. The driver gives them the engine, with `createDataService` of `src/db/data.ts`, which also takes how a statement is opened: `openDataSource` for PostgreSQL. The engine writes the SQL: PostgreSQL compares with `IS NOT DISTINCT FROM`, MySQL with `<=>`, SQLite with `IS`.
- The rule is the same everywhere: one transaction, each statement matches the key and the original values, and must touch one row. MySQL must then count the rows it found, not those it changed.
- A value that does not match its own text, such as a `FLOAT` of MySQL, needs a comparison of its own, which `buildChanges` chooses by the type of the column. `value-parts.ts` of `src/engines/mysql/` has those of MySQL and MariaDB: how a value is written, how a key is found, and how a value that was read is found again.
  - A `FLOAT` is compared as a `DOUBLE`, so what is shown as `0.1` is found with 0.10000000149011612. Filters do the same.
  - A text and a JSON are compared byte by byte: with `=`, most collations do not see that `abc` became `ABC`. A key is compared with `=`, as its index does.
  - Bytes, geometry and vectors are sent as hexadecimal digits in `UNHEX(?)`, and a `BIT` with `CONV(?, 2, 10)`.
- A table that cannot be rolled back, such as one of MyISAM, can be edited, and the review says before anything runs that the changes are not all-or-nothing. `Relation.withoutRollback` has the name of what stores it. Its statements run last, once the others are accepted and every row that they expect was compared. What stays written after a failure is in `ApplyFailure.written`, with a message that says so: these changes leave the queue, and the review shows the rest. Nothing says "Nothing was written" then.
- Without `RETURNING`, the engine reads the row again by its key before the commit, in the same transaction. When it cannot, as for a key that a trigger chose, the row of the `AppliedChange` is empty and the grid reads its window again. It never shows a guess.
- What the review shows (`BEGIN`, the statements, `COMMIT`) is what is sent, so its first and last lines come from the dialect (`transaction`).
- A table without a primary key is locked, unless its engine numbers its rows (`Relation.rowNumber`). That number can be given to another row later. So the rows can only be changed when the number and every column are in the result, and all the values are compared: `EditTarget.compared` says which, and `UpdateChange.original` has them.

**MySQL and MariaDB** share theirs: `create-changes.ts` and `apply.ts` of `src/engines/mysql/`. Each engine has a `changes.ts` with its dialect.

- There is no `RETURNING` in it, even for MariaDB, which has none for an update. The row is read by its primary key, or by a unique key whose values are all known. `LAST_INSERT_ID(0)` comes before an insert that takes a number, so that the one of an earlier row is never taken for its own.
- The comparison ends with `LOCK IN SHARE MODE`: a plain `SELECT` would read the row as it was when the transaction began. MariaDB 11.6 and later refuse the update itself (error 1020), which is a conflict too.
- A server that is not strict writes another value than the one it was given, with a warning. That is a failure here, and it is undone.
- After a `ROLLBACK`, the warning 1196 tells that something stays, as when a trigger wrote in a table of MyISAM. The result says it.
- MySQL with GTIDs, the default since 9.7, refuses a transaction that writes in both kinds of tables. Nothing is written, and the message asks to apply the changes to the other table apart.

**SQLite** has its queue, in `src/engines/sqlite/changes.ts` and `apply.ts`.

- `applyChanges` sends the whole queue in one message. It starts with `BEGIN IMMEDIATE`, which takes the right to write at once: a file that another program writes is said to be locked before anything runs, and the queue keeps its changes.
- After a statement that found no row, everything is undone, then a second message asks what changed in that row. Another program can change it again in between: what is said is the row as it is then.
- Texts are compared with `COLLATE BINARY`. In a column that ignores the case, `Ada` would otherwise pass for `ADA`, in the key too. The price: the index of a key declared `COLLATE NOCASE` is not used, and each of its rows is looked for in the whole table.
- `UPDATE` has no `DEFAULT` in SQLite: the default of the table is written in its place.
- A row with NULL in its primary key cannot be changed, as several can have it.
- **Limits.** A table with `ON CONFLICT REPLACE` in its definition deletes the rows that are in the way of a change, as its author asked. An order to cancel that arrives between the commit and its answer is told as cancelled, although the changes are written.

#### Plans, import and export

- `readPlan` gives a tree of `PlanNode` (`src/core/plan.ts`). The label of a node is made by the engine, and the interface only makes it safe to show. Costs, rows and times can be null: the Explain tab leaves out what no node has, such as the bars and their column without costs and times. It never shows a cost among times.
- `capabilities.explain` says what can be measured, and `src/ui/explain/measuring.ts` what the user is told about the rest. A command whose help depends on the engine has `Command.offered`.
- The position of an error of `readPlan` is the one in the statement that was given, whatever the engine sent around it.
- PostgreSQL always has its costs and the rows that it expects: its own `PlanNode`, in `src/engines/postgresql/explain.ts`, says so. `datasource.ts`, beside it, reads it to choose its windows.
- **SQLite** has `readPlan` in `src/engines/sqlite/explain.ts`: its `explain` is `plan`.
  - It reads `EXPLAIN QUERY PLAN`, which has no cost, time or count of rows. Its steps are under a node `QUERY PLAN`, as in the program `sqlite3`. The table and the index of a step are only in its label: SQLite writes the alias in place of the table, and quotes no name. `Enter` shows the whole step, whose end can be cut in a narrow panel. The plan is copied as JSON, a row of the answer on each line.
  - A statement for which SQLite gives no step, such as `INSERT ... VALUES`, `CREATE TABLE` or a `DELETE` of a whole table, is refused with the reason. So is a `PRAGMA`: SQLite applies `EXPLAIN PRAGMA foreign_keys = 0`.
  - To cancel a plan only stops waiting for it. The statement goes on for a few milliseconds, as stopping it would end the session, and the transaction of the user with it.
- **MySQL and MariaDB** have a `readPlan` each, in `src/engines/mysql/explain.ts` and `src/engines/mariadb/explain.ts`, and their `explain` is `measure-reads`. Each reads its own answer into steps (`src/engines/mysql/plan-steps.ts`), which one function makes a plan of.
  - Both servers run some sub-queries to plan a statement, and the functions in them: an `EXPLAIN` alone can write. So every plan is undone. What reads goes in a read-only transaction, where a function that writes is refused. The rest goes in a transaction that is rolled back. In a transaction of the user, it is rolled back to a savepoint. Nothing undoes what a function writes there, or for a statement that writes, to a table without transactions, such as one of MyISAM.
  - Neither server plans a statement that writes while nothing can be written. So on a read-only profile, such a statement has no plan, and the message says it.
  - MySQL is asked for its tree (`FORMAT=TREE`, from 8.0.21 on). Its steps keep the words of the server, which quotes no name and writes an alias in place of the table. An `UPDATE` or a `DELETE` of one table has no tree: its plan comes from the table of `EXPLAIN`, without costs. Times are those of all the loops, as for PostgreSQL. The sub-queries of the columns are below the top node, whose time counts them.
  - MySQL gives a part of the plan when the limit of time stops a statement that is measured. It is told as the error that it is.
  - MariaDB is asked for its JSON. It has a cost from version 11 on, which is in milliseconds, so a cost below 0.01 is shown with its first two digits that matter. Version 10.6 gives the same key to every table of a join, and a parser of JSON would keep the last one only: the keys are numbered first.
  - A step without a cost of its own takes that of the steps below. An estimate that is too high is not reported where a `LIMIT` can have stopped the step.
- An import checks values with the codecs and sends them through the driver: see `data.importRows` in "Architecture". An engine without a way to take rows as they are read collects them with `allRows`. `src/db/import.ts` inserts rows that are in memory, and looks for the one at fault. How many parameters a statement takes, and what an error says about the rows, the value and the columns, are the engine's: `ImportRules`.
- **MySQL and MariaDB** have their own import, `src/engines/mysql/import.ts`: the text of a file is another value for their bytes, bits and booleans.
  - Every value is checked before anything is sent, with the length of a `CHAR` or a `VARCHAR`. A `0` for a column that the server numbers is refused, as the server would write the next number in its place.
  - The rows go 500 at a time, or fewer when they are long, in one transaction. When a statement is refused, the same rows are sent again up to there, then one by one, and undone: this names the row. What a server that is not strict would change is refused too.
  - A table that cannot undo a change receives its rows one by one. The preview says so, and after a failure or a cancel `ImportFailure.written` counts the first rows, which stay.
- CSV and JSON are the same for every engine. The SQL export uses `literal` with `export`, the names of the dialect, `identityOverride` and `defaultRow`.

### Profiles

```toml
[profiles.shop-mysql]
engine = "mysql"          # mysql, mariadb or sqlite. Absent: PostgreSQL
host = "localhost"
database = "shop"
user = "ada"

[profiles.notes]
engine = "sqlite"
path = "../notes.db"      # from the .postuisql/ directory, like sslrootcert
```

- PostuiSQL never writes `engine` for PostgreSQL, and `ConnectionTarget.engine` is then absent in memory too. A file of today loads and is saved without a change.
- `v0.1.0` refuses a profile with a key it does not know and loads the others. So a team can share a file that has profiles of other engines: older versions only miss those.
- An engine that this version does not know refuses that profile only, with the file and the line. So does a key that its engine does not have, such as `path` for PostgreSQL. Nothing is said of the other keys of an unknown engine, except of a password.
- `engine = "postgresql"`, written by hand, is accepted and kept in the file, and is absent in memory.
- Whatever copies a profile or a target copies its `engine`: without it, the server would be taken for one of PostgreSQL and be offered `PGPASSWORD`. `src/core/profile.ts` has the usual copies.
- URL schemes: `postgres`, `postgresql`; `mysql`; `mariadb`; `sqlite`, as in `sqlite:notes.db`. The slashes can only be left out for a file.
- **The path of a file** is the `database` of its target, whole. In `profiles.toml` it starts from `.postuisql/`, and `~` is the home directory. A file of the repository is written from `.postuisql/` in a profile of the repository, so that a team can share it, also when a link or a short name of Windows (`RUNNER~1`) gives one of them another path: their real places are then compared (`pathFromRepository` of `src/config/paths.ts`). Any other path is written whole, and one that means the same file is kept as it was typed. In the form, in a URL and on the command line, it starts from the current directory.
- Nothing is decoded in the URL of a file, and nothing is an option: `%20`, `#` and `?` can be in its name. `sqlite::memory:` is refused.
- `postuisql <word>` looks for a profile first, then for an existing SQLite file: an empty one, or one that starts as SQLite does. A word that ends as its files do (`.db`, `.db3`, `.sqlite`, `.sqlite3`) and leads to none says where it looked.
- `DATABASE_URL` of another system counts as none, until its engine is there. So does the one of a SQLite file that is not there: a relative path starts from the folder of the `.env` file, which is not the rule of every program. `file:` URLs are left alone.
- A file that is opened without a profile is named with its folder, as in `data/notes.db`.
- MySQL and MariaDB read `MYSQL_PWD`, after the keychain, and nothing else: not `~/.my.cnf`, whose options are many, nor `MYSQL_HOST`. Their URL must name a database. Its host `localhost` is reached by the network, and a socket is a host that is a path, or `?socket=`.
- `PG*`, `PGPASSWORD` and pgpass belong to PostgreSQL, and are never sent to another server: `SecretService.find` looks in the keychain, then calls `findPassword` of the driver of the target, and of no other. The keychain serves every engine, under the same names. When a password is refused, `passwordPlace` says where it was found: an engine with other places adds them to `EnginePasswordSource`.
- The form of a new profile is that of PostgreSQL, as today, without a field for the engine. A URL pasted in it gives its engine to the profile, and changes the form to the fields of its engine (`ProfileRules.fields`). `N`, in the Profiles panel, creates a profile of another engine: `profiles.new-other`, which asks which one when there are several. During a search, `N` stays the previous match. SQLite has a path, `read_only`, and no password.
- No password is looked for, asked or kept for an engine whose `fields` have none.
- CLI: the commands do not change. `profiles list` and `profiles show` have a key `engine`, always there, after those of a profile of PostgreSQL. Only `ssh` comes after it. A profile of a file has its path in `database`, and `null` in `host`, `port`, `user` and `sslmode`. Commands take the name of a saved profile, whatever its engine.

### In the native binary

- `npm run generate` lists the engines by the names of their files, in `src/generated/engines.ts` and `src/generated/drivers.ts`, as it does for features. They are static imports: nothing is loaded at run time, and every engine is in every binary.
- PostgreSQL is the default by its id, never by its place in the list. The two files of an engine are added last, in the ticket that makes it usable: until then its modules are compiled by `check:native` and are in no binary.
- The engine of a connection is found by its id in `connection.target.engine`, with `engineOf` of `src/engines/index.ts`. An id that this version does not have is an error, and never becomes PostgreSQL. It is not a field of `Connection`, whose fakes in `src/core` cannot import an engine.
- Engines and dialects are passed whole, as the types `Engine` and `Dialect`, and written as full literals in the order of the type. Never compare two of them with `===`, never spread one, never pass one as a smaller type (SC6001, SC6014). A prototype that puts the PostgreSQL code of today and a second, smaller engine behind this contract compiles without a finding, and prints the same in Node and natively.
- Measured on macOS arm64, stripped, where PostuiSQL is 16.9 MB:

  | Program | Size |
  | --- | --- |
  | Sockets, TLS and hashes, without a client | 1.5 MB |
  | The same with the PostgreSQL client | 3.0 MB |
  | The same with its catalog, rows, DDL, import, queue and plans | 4.7 MB |

  A server engine should therefore add at most about 3 MB, and less as it shares code.
- Each engine was then measured in the app itself (TSQL-223), by a build with it and one without it. The guard allows 24 MB:

  | In the app | Adds | The whole |
  | --- | --- | --- |
  | PostgreSQL alone | | 18.0 MB |
  | SQLite: 1.75 MB for its library, the rest for our modules | 3.4 MB | 21.4 MB |
  | MySQL and MariaDB, which share nearly all their code, once they were registered (TSQL-199) | 2.2 MB | 23.6 MB |

  These were builds without the usage profile. TSQL-235 then brought the whole from 23.7 to 21.2 MB: 0.9 MB by reading JSON in another way ("Native build rules"), and 1.55 MB with the profile ("The usage profile"). An engine weighs less since, and was not measured again.

### Tests of the engines

Built, and used by the four engines.

- **The tests of `v0.1.0` are the proof.** They change in their import lines only. When a function gains a dialect, `src/engines/postgresql/` exports the version bound to PostgreSQL, with the old name and arguments, and its tests import that one. For a function of the interface, which an engine cannot import, that version is in the `testing.ts` of its folder. `guard:tests` ignores the paths of imports and follows files that move.
- The fakes of `src/core/fakes` stay PostgreSQL, and so does `--demo`.
- Each engine has the same `shop` data, as far as its types go: `seed/*.sql` for PostgreSQL, where they are, `seed/mysql/` for MySQL and MariaDB, `seed/sqlite/`. A table that only makes sense for one engine is only there.
- MySQL and MariaDB run the same files of `seed/mysql/`, and hold the same rows. A file such as `04-objects.mariadb.sql` is for one of them only. A schema is a database there, so each copy is two: `shop` has the tables, and `shop_audit` has `events`. The files write `` `audit` `` for the second one, and `auditOf` of `scripts/mysql.ts` gives its name. Neither server can copy a database, so a copy creates the tables and the objects again and takes the rows from the template: about 2 s.
- SQLite has one file, so `events` is in `main` with the rest. Its seed also has what only SQLite does: a table `WITHOUT ROWID`, a `STRICT` one, a full-text search and a value of another class than its column. A template and its copies are files in `postuisql-sqlite-databases`, in the temporary directory of the system, and a copy takes a few milliseconds.
- `docker-compose.yml` has one service per server. PostgreSQL has no profile, and any other is behind the profile named after its engine, so that `npm run db:up` starts PostgreSQL alone and `npm run db:up -- <engine>` that engine alone: 54329 PostgreSQL, 54330 MySQL, 54331 MariaDB. For SQLite, it makes the file and prints its URL. `db:reset` takes an engine too, and `db:down` stops them all.
- `scripts/servers.ts` lists the development servers, by the id of their engine: how one loads the seed, copies it, runs SQL without our client and drops a copy (`DevelopmentServer`). That of PostgreSQL is in `scripts/database.ts`, those of MySQL and MariaDB in `scripts/mysql.ts`, that of SQLite in `scripts/sqlite.ts`. An engine without a server, such as SQLite, has no `service`. `createDatabaseOn(server)` of `test/helpers/db.ts` gives a test file a database of its own on any of them; `createTestDatabase()` stays that of PostgreSQL.
- `npm run test:int` still means PostgreSQL, and leaves out the folders of the other engines. `npm run test:engine -- <engine>` runs `src/engines/<engine>/**/*.int.test.ts` and `test/engines/<engine>/`, each file on a database of its own. It is one script for all, because a test of `v0.1.0` lists those that run tests. They run natively too, with `passNatively` of `test/helpers/native-tests.ts`, in `test/engines/<engine>/native.int.test.ts`. For PostgreSQL that file has the common checks only: `test/connection-native.int.test.ts` runs the others.
- What a shared server cannot do, such as several versions, accounts for each way to log in or global settings, runs on four servers of its own: MySQL 8.4 and 9, MariaDB 10.11 and 11. A test file gets them with `useLoginServers` of `test/helpers/login-servers.ts`.
  - A run starts them once, for the files with Node and for their native runs, in a process of its own (`scripts/keep-login-servers.ts`). It removes them at the end, also when the run is stopped or killed. `npm run test:engine` starts it, and a file that runs alone starts its own.
  - One file has them at a time, and may change anything. They are cleaned for the next one: databases, accounts, global settings and the files of `INTO OUTFILE`. Sharing them with a database for each file is not possible, since accounts and settings belong to the whole server.
  - Two runs never have servers at the same time on one machine: the second waits, in a queue beside that of the compiles. Each has the versions and the options of its own checkout.
  - Each container has a limit of memory (`memoryMb`), and is the first to be stopped when Docker itself has none left.
- One set of checks runs on every engine, `checkEngine` of `test/engines/checks.ts`, called by `test/engines/<engine>/checks.int.test.ts`: connect, the seed, cancel, refuse writes when read-only, page to the last row, edit, conflict, apply, import, export, explain. The engine gives what cannot be written the same way everywhere, such as a slow query and its own ways to write. What a capability turns off is checked to be refused, not skipped: with a `RefusedError`, by `connect` for a read-only target, by `CatalogService.databases` and by `readPlan`. `test/engines/checks.test.ts` proves it on engines in memory, since PostgreSQL has every capability. The same files call `checkAdmin` of `test/engines/admin-checks.ts`, which runs the queries of `Engine.admin`.
- In CI each engine is a job of its own, so that PostgreSQL's takes no longer: `integration` in `ci.yml` is that of PostgreSQL, and another engine adds one that runs `npm run db:up -- <engine>` and `npm run test:engine -- <engine>`. MySQL and MariaDB run on Linux, SQLite on the three systems.
- A release runs the jobs of the engines in `src/generated/engines.ts` only. The job of any other has the condition `!startsWith(github.ref, 'refs/tags/')`: it runs on every branch and pull request and is skipped in a release, which GitHub counts as a success. The ticket that adds the two files of an engine removes the condition, and `test/workflows.test.ts` fails when one is done without the other.
- `test/servers.test.ts` fails when a server has no job in CI, or when an engine of the app has no server, no common checks, no native run of them or no job in CI.

### What must survive

Everything that PostgreSQL users have in `v0.1.0` was looked for in the code, and nothing was found that cannot go behind this boundary. Four things need care:

- the size of the binary, which grows with each engine even for those who only use PostgreSQL;
- the tokenizer, the completion and the grid, which run at each key: their budgets are in "Performance";
- the messages that name PostgreSQL: the name comes from the engine and the sentence stays the same, letter for letter;
- the safety of read-only connections and the risks of statements, which must never fall back on a default dialect.

### Order of the moves

Each step is one ticket or two, changes nothing that a user can see, and leaves the tests and both guards green. No step adds an engine.

1. `guard:tests` accepts changed import lines and moved files, and nothing else.
2. `ServerError` and `problem`, read by the UI and the CLI instead of codes.
3. `Engine`, the registry and `postgresqlEngine`, with its names, capabilities and messages.
4. Types: the UI, the CLI and `src/io` ask the registry of types, not lists of numbers.
5. Dialect, one user at a time: the tokenizer and the statements, then parameters, names and filters, then the completion and the formatter.
6. The SQL of the change queue, the import and the plans.
7. `EngineDriver`: the catalog, DDL, policies and rows move to `src/engines/postgresql/`, and `src/services.ts` chooses the driver of a connection.
8. Profiles, URLs, passwords and the form follow `ProfileRules`. `engine` is read, and only PostgreSQL is known.
9. The tests, the seed and CI take an engine.
10. A test refuses the name, the codes and the type numbers of PostgreSQL outside of its engine. The boundary is closed.

## Performance

The native executable has budgets, which `npm run bench` measures on the seed:

| What | Budget |
| --- | --- |
| From the start of the program to its first frame | 50 ms |
| From the start of the program to the tables of the server on the screen | 100 ms |
| `postuisql query` for 1,000 rows, from its start to its end | 150 ms |
| From opening `audit.events` (1,000,000 rows) to its last row on the screen | 200 ms |
| From the key that changes a filter to the rows it keeps | 30 ms |
| From a key to the bytes of its frame, in `audit.events`, in the help, in 5,000 lines of SQL, in a statement of 2,000 lines and in a chart of 10,000 rows shown full screen | 8 ms |
| Memory once connected, before anything is opened | 20 MB |
| Memory after reading `audit.events` to its end | 150 MB |
| Size of the executable | 24 MB |

The middle of the measured times counts, as other programs slow down some of them. The benchmark is not part of `npm run verify`: a busy machine would fail it.

## Other engines

MySQL, MariaDB and SQLite must cost nothing to those who use PostgreSQL: the reference is what they have in `v0.1.0`, and two guards compare every change with it.

**Every ticket of the module "Other engines" runs both guards before its review, and writes their result on the ticket. A red guard that cannot be made green inside the ticket stops the whole module, and is reported to the user, who decides whether to abandon it.** Raising a tolerance, recording another reference or approving a loss for PostgreSQL users does not make a guard green: only the user can decide that.

### `npm run guard`

It measures the native executable on the seed, as `npm run bench` does, and fails when a measure is worse than that of `v0.1.0` by more than its tolerance. It names those that are.

- `test/guard/speed.json` holds the values of `v0.1.0` with the machine they were taken on. Times of two machines cannot be compared, so on another one the guard ends with status 2. `npm run guard -- --record` builds `v0.1.0` from its tag, measures it with the scenarios of the checkout, and adds the machine.
- A value is the best of 5 rounds, and that of a round is its middle one. Up to 10 % above the recorded one, or 3 % for the memory after 1,000,000 rows, it passes.
- What is further above, even within its tolerance, is measured again in turns with `v0.1.0` itself, 5 to 10 rounds each, and then compared with the higher of its recorded value and the one of that moment. The executables of `v0.1.0` are built once, in `dist/guard/`.
  - The recorded value alone says little about a few per cent. The same executable can take twice as long on another day: when the machine is busy, and also when it rests, since its processor slows down between two keys. So a low load is not worth waiting for: `postuisql query` was slower and less steady at rest than with 12 busy processors.
  - For what starts the program (first frame, connection, `postuisql query`), a turn is one start, and the middle one of all the starts is compared. Two builds of `v0.1.0` then differed by up to 6 %, against 13 % when each did a whole round before the other.
  - `postuisql query` changes the most with the machine: more than a third of it is the keychain, asked through a second program (`security` on macOS). The connection is measured with a URL, which needs no keychain.
  - The memory after 1,000,000 rows hardly depends on the load, but one scan says little about a few per cent: scans of one executable differ by up to 5 %, in the buffers that the rows arrive in. So the rows are read in each of the 5 rounds, and the lowest value counts. The size of the executable is hardly in it: only the pages that the program writes to are counted, not its code.
  - Between two letters, the scenarios of the editor wait without sleeping. When they slept for a millisecond, a quiet machine slowed the processor down: with the same number of cycles, a letter in 5,000 lines took from 1.84 to 3.10 ms from one run to the next, so two equal versions could differ by half. Awake, it takes 0.86 to 0.88 ms.
  - These two measures are always taken in turns with `v0.1.0`, and compared with it at that moment alone. It was recorded with scenarios that slept: awake, `v0.1.0` also takes less than its record (1.33 ms for 1.73 in a statement of 2,000 lines), which would let a real rise pass.
- The tolerances are in `scripts/guard-report.ts`:

  | What | Tolerance | Why |
  | --- | --- | --- |
  | Times below 10 ms | 50 % | Between runs of one executable, at a load of 8 to 26 on 18 processors, the best round changed by up to 25 % |
  | The connection, the last row and `postuisql query` | 40 % | They changed by up to 20 % |
  | Memory | 15 % | It changed by 6 % |
  | Size of the executable | Its budget, 24 MB | The user accepted that the other engines make it larger: about 1.8 MB for SQLite, and up to 3 MB for each engine with a server |

- What `v0.1.0` did not have, such as a chart shown full screen, has nothing to be compared with: only its budget counts, in `npm run bench`. Its scenario goes in `test/programs/bench-added.ts`, since `bench.ts` and `bench-session.ts` are also compiled with the sources of `v0.1.0`.
- It does not run in CI, whose machines differ from one run to the next and are shared with others. It runs on the machine where the tickets are worked on and reviewed, which is in the file.

### `npm run guard:tests`

It fails when a test, a snapshot, or a line of `docs/keys.md` or `docs/cli.md` of `v0.1.0` changed or is gone. Those documents are generated for the comparison, so an old one on the disk does not matter. CI runs it on every push.

- Adding is free. A file of tests may move, and the paths of its imports may change, as long as each test stays the same.
  - It moves as a whole to one new file, with its snapshots next to it. It is compared with that file only, so that a change cannot hide behind the same helper in another one. Its tests cannot be split between files, or join those of a file that `v0.1.0` had.
  - It must still run the same way: a unit test cannot become an integration test.
  - A path given to `new URL(..., import.meta.url)` may change when it leads to the same file from the new place.
  - An import may come from another module of ours, but a name must stand for the same export: `accept as check` instead of `check` is a change, and so is another package.
- The helpers and the loops of a file of tests count as tests, and so do the native comparisons of `test/programs/`.
- A change that is right for PostgreSQL users is approved with `npm run guard:tests -- --approve "<reason>" "<part of its name>"`, which writes it in `test/guard/approved.json`. The approval is for that text only: the next change needs another one.

## Testing

- Unit tests (`*.test.ts`, node:test) next to the code.
- UI tests drive the real app headlessly on fakes (`openUiTest` in `test/helpers/ui.ts`): press keys, read the screen, assert.
- Integration tests (`*.int.test.ts`) run against the Docker Postgres 18 seed. Each test file gets its own database cloned from a template, so parallel runs never interfere. Those of `src/pg`, `src/db`, `src/engines/postgresql` and `test/engines/postgresql` run a second time compiled to a native executable, TLS included, against a server started by the test with the certificates of `test/fixtures/tls/`. Channel binding needs a PostgreSQL that has TLS itself: `test/helpers/tls-server.ts` gives one to a file, in a container of its own. `test/cli.int.test.ts` runs the command line itself, with Node and as a native executable.
- The test files that run the whole app as a native executable share one, built by the first that needs it (`nativeApp` in `test/helpers/native-app.ts`). It is made in each run, so it is never older than the sources. Its build takes up to a few minutes in CI, beside the other tests, so its time limit only catches a hang.
- End-to-end scenarios in `test/e2e/` at 80x24 and 160x50.
- CI (`.github/workflows/ci.yml`) runs the steps of `npm run verify` on Linux, macOS and Windows, the keychain test on macOS and Windows, the clipboard test on all three (on Linux with `xclip`, in a virtual screen), the interface in a pseudo console on Windows (`test/windows-console.int.test.ts`), and, on Linux, the integration tests and `npm run guard:tests`. Windows builds need `zig`, which scriptc links with there. A step runs even when an earlier one failed.
- `.github/workflows/binaries.yml` runs `npm run package` for each target on a runner of that system, which runs the packed binary before uploading it.
  - It runs on every push to `main`, in a release and when started by hand. `binaries-branch.yml` starts it on another branch, only when a file that affects packaging changed.
- On `main`, a run that has started always finishes, and at most one run of each workflow waits: that of the newest commit. A commit merged in between may have no result of its own. On other branches and pull requests, a new push cancels the previous run. A release is never cancelled and never waits for another run.

## Changing tables

Tables, columns, indexes and constraints are created, changed and dropped from forms, and the SQL is shown before it runs. This is the design of TSQL-106. **Built**: the types, what runs a plan (TSQL-244), the review (TSQL-249), what follows a change (TSQL-250), the plans of PostgreSQL (TSQL-247), those of MySQL and MariaDB (TSQL-255), and those of SQLite for what it changes in place (TSQL-256). No key opens a form yet.

- **One form is one change.** A form leads to the review of its SQL, and the review runs it. Changes of structure do not wait in a queue.
- **The review is its own**, not the one of the change queue. That one promises a single transaction, conflicts found row by row, and `u`. No engine can undo a change of structure once it is committed, and MySQL and MariaDB have no transaction for it.
- **The forms cover what is changed every day.** For the rest, `e` in the review puts the SQL in the SQL panel, to be completed by hand.

### Where it is

The Structure tab already lists the parts of the open table, so they are changed there. A table is created, renamed and dropped where the tables are, in the Schema panel.

| Context | Keys |
| --- | --- |
| Schema | `n` new table · `r` rename the table · `dd` drop it |
| Structure | `a` add to the section of the cursor: a column, an index, a constraint or a foreign key · `e` change the column · `dd` drop the row under the cursor |
| New table | `a` add a column · `c` add a constraint · `e` change the line · `dd` remove it · `J` `K` move a column down, up · `r` change the name and the schema · `Enter` review the SQL · `Esc` close, after a question when something was typed |
| Review of a change of structure | `Enter` run · `e` put the SQL in the SQL panel · `y` copy it · the scrolling keys of the cell detail · `Esc` or `q` go back to the form, as it was filled · while it runs, `Esc` or `Ctrl+c` cancel |

- `n` in the Schema panel stays the next match while the list has a search, as in Profiles.
- A section without rows has the row `none`, where `a` works too. Under `Constraint`, `a` asks whether it is a primary key, a unique constraint or a check. Under `Referenced by`, `Trigger` and the policies, these keys say that the row is changed elsewhere, or in SQL.
- An index or a constraint has no `e`: a message says to add another one, then to drop this one.
- These keys are also those of the DDL view: they then do nothing and say that `D` shows the parts again.
- All of them have `edits: true`. There is no command after `:`, since every change starts from a row or from a table.

The Structure tab at 80x24:

```
╭─ 1 Profiles ───────────╮╭─ 5 SQL · orders ───────────────────────────────────╮
│ ● shop-local      repo ││ 1   SELECT * FROM public.orders;                   │
│ ○ shop-staging    repo ││                                                    │
│ ○ shop-prod    RO user ││                                                    │
│                        ││                                                    │
│                        ││                                                    │
│                        ││                                                    │
│                        │╰────────────────────────────────────────────────────╯
│                        │╭─ 6  Results  Structure  Chart  Explain  Relations ─╮
│                        ││ Column         Key  Type           Null  Default   │
│                        ││   id           pk   bigint         no    by defau… │
│                        ││   customer_id  fk   bigint         no              │
╰────────────────────────╯│   status            order_status   no    'pending… │
╭─ 2 Schema ─────────────╮│   total             numeric(10,2)  no              │
│ ▾ public               ││   currency          char(3)        no    'EUR'::b… │
╰────────────────────────╯│   items             jsonb          no              │
╭─ 3 Changes ────────────╮│   shipped_at        timestamptz    yes             │
│ Nothing queued         ││   created_at        timestamptz    no    now()     │
╰────────────────────────╯│ Index                     Kind     Definition      │
╭─ 4 Queries & reports ──╮│   orders_pkey             primary  btree (id)      │
│ ◇ pending-orders       ││   orders_customer_id_idx           btree (custome… │
╰────────────── snippet ─╯╰──────────────────────────────── table · 8 columns ─╯
  NORMAL  shop-local › public.orders  postgres@localhost:5432/shop
 Enter open · / search · a add · e change · dd drop · D DDL · ? help
```

`e` on `currency`, then the review that `Enter` opens:

```
╭─ Change a column of public.orders ───────────────────────────╮
│   Name          currency                                     │
│ › Type          text                                         │
│   Convert with  nothing: as the server does                  │
│   Can be NULL   ‹ no ›                                       │
│   Default       'EUR'                                        │
╰──────────────────────────────────────────────────────────────╯
 Tab next field · Enter accept · Esc cancel

╭─ Change public.orders ─────────────────────────────────────────────────────╮
│ Nothing has run yet. This runs on shop-local, in one transaction.          │
│ Nobody can read or write public.orders while its rows are converted.       │
│                                                                            │
│   BEGIN;                                                                   │
│                                                                            │
│   SET LOCAL lock_timeout = '5s';                                           │
│                                                                            │
│   ALTER TABLE public.orders                                                │
│     ALTER COLUMN currency DROP DEFAULT,                                    │
│     ALTER COLUMN currency TYPE text,                                       │
│     ALTER COLUMN currency SET DEFAULT 'EUR';                               │
│                                                                            │
│   COMMIT;                                                                  │
╰────────────────────────────────────────────────────────────────────────────╯
 Enter run · e edit in the SQL panel · y copy · Esc back
```

A new table at 160x50, over the panels. It is a list that stays open while its lines are changed, as the filter builder is. These are the rows around it:

```
│                                ││   created_at        timestamptz    no    now()                                                                             │
│                                ││ Index                     Kind     Definition                                                                              │
│                             ╭─ New table public.shipments ─────────────────────────────────────────────────────────────────────╮                             │
│                             │   Columns                                                                                        │                             │
│                             │     id           bigint       pk      not null  a number, unless given                           │                             │
│                             │   › order_id     bigint               not null                                                   │                             │
│                             │     carrier      text                 not null  default 'post'                                   │                             │
│                             │     shipped_at   timestamptz          null                                                       │                             │
╰─────────────────────────────│   Constraints                                                                                    │                             │
╭─ 3 Changes ─────────────────│     foreign key  (order_id) → orders (id), delete: cascade                                       │                             │
│ Nothing queued              │     check        (shipped_at > '2020-01-01')                                                     │                             │
│                             ╰──────────────────────────────────────────────────────────────────────────────────────────────────╯                             │
  NORMAL  shop-local › public.orders  postgres@localhost:5432/shop · PostgreSQL 18.1
 a add a column · c add a constraint · e change · dd remove · J move · Enter review the SQL · Esc close
```

At 80x24, the same list has 78 columns and scrolls. `n` asks for the name and the schema first. The list then starts with one line, a primary key `id` that the server numbers, in the way of the engine: `dd` removes it.

What was considered and dropped:

| Idea | Why not |
| --- | --- |
| A panel of its own | The numbers of the panels never change, and every layout would have to make room for it |
| A results tab of its own | It would repeat the list of the Structure tab |
| Editing in place, as in the grid | What a column takes depends on its type and on the engine: it needs labels and a place for the reason of a refusal |
| A queue of changes of structure, applied together | On MySQL and MariaDB, a queue that fails in its middle stays half done. On the others, later forms would have to show a table that does not exist yet |
| The change queue | See above. Its rows could also be about a column that the same queue drops |
| Only writing a template in the SQL panel | The user would have to know what a `MODIFY` forgets, and how SQLite creates a table again. It is what `e` gives, once the SQL is right |

### What the forms have

| | PostgreSQL | MySQL | MariaDB | SQLite |
| --- | --- | --- | --- | --- |
| Create, rename, drop a table | yes | yes | yes | yes |
| Add a column: name, type, NULL, default | yes | yes | yes | yes |
| A column that the server numbers | identity, `always` or `by default` | `AUTO_INCREMENT`, on a key | `AUTO_INCREMENT`, on a key | `INTEGER PRIMARY KEY`, in a new table |
| A column computed from others | `STORED` | `STORED` | `STORED` | `VIRTUAL` |
| Rename a column, change its type, NULL and default | yes | yes | yes | the name in place, the rest by creating the table again |
| Drop a column | yes | yes | yes | yes |
| Primary key, unique, check, foreign key: add and drop | yes | yes, the checks from 8.0.19 | yes | by creating the table again |
| `ON DELETE`, `ON UPDATE` of a foreign key | the five actions | without `SET DEFAULT` | without `SET DEFAULT` | the five actions |
| Index: create and drop, unique, several keys, `DESC` | yes | yes | yes | yes |
| Index on an expression | yes | from 8.0.13 | no | yes |
| Index on a part of the rows | yes | no | no | yes |
| Method of an index | `btree`, `hash`, `gin`, `gist`, `brin`, `spgist` | the one of the server | the one of the server | the one of the server |

- What an engine does not have is not a field of its form, and a sentence below the fields says so: `MySQL has no index on a part of the rows.` The sentence comes from the engine.
- The default of a column, a check, an expression, the condition of an index and the type are SQL, as the Structure tab shows them: `'EUR'`, `now()`, `numeric(10,2)`. DDL takes no bound parameter, so they are written in the statement.
  - Each has to be one piece of SQL, read with the tokenizer of the dialect: no semicolon, no comment, and every string and parenthesis closed. Otherwise the form refuses it, so that nothing can end the statement or hide the end of it. Whether it means something is for the server.
  - Names are written by `quoteIdentifier`.
- A type, a column and a table are suggested below their field, as in a cell of the grid: `Ctrl+n` and `Ctrl+p` move, `Tab` takes the highlighted one and goes to the next field. Any other text can be typed.
- An empty default means none. A column that is numbered or computed has no field for it, and its expression cannot be changed: drop the column and add it again.
- A name that is left empty for an index or a constraint is chosen by us, in the way of PostgreSQL (`orders_status_idx`, `orders_status_key`, `orders_status_check`, `orders_customer_id_fkey`), with a number when it is taken. So the review shows the name that the row will have.
- Only what was changed in the form is written. A form where nothing changed opens no review and says so.

### Safety

**A read-only profile** opens no form: the actions have `edits: true`, and the message is the usual one. Whatever reaches the connection all the same is refused by the engine, as any write.

**Before a form opens**, these are refused with a message:

| When | Message |
| --- | --- |
| a transaction of the user is open | `A transaction is open. Run COMMIT or ROLLBACK before you change a table.` MySQL and MariaDB would commit it |
| a statement is running | the one of a run |
| rows of the table are queued | `3 changes of public.orders are queued. Apply or discard them first.` |
| it is a view, a foreign table or a table of the system | `The forms only change tables. Write the statement in the SQL panel.` |

- **Queued rows block the change of their table**, whatever it is. A queued change has the names of the columns and their values as text, which a new name or a new type makes wrong, and one rule without exceptions is easier to remember. The rows of other tables do not matter, and neither does creating a table.
- After a change, the undo history of the queue is forgotten, and the queue itself stays. Otherwise `Ctrl+r` could bring back a change to a column that is gone.

**The review** shows everything that is sent, with the settings and the transaction. What we only read is not shown. Above it are, in this order:

1. Where it runs, and what a failure leaves: `in one transaction` for PostgreSQL and SQLite, `It is kept as soon as it has run: ROLLBACK does not undo it.` for MySQL and MariaDB.
2. What is lost, in the colour of errors: `The column note is dropped, with its value in about 1.0M rows.`, `The index orders_note_idx goes with it.` PostgreSQL drops the indexes and the checks of a column without a word.
3. What others notice: `Nobody can write in public.orders until the index is built.`
4. What can change without an error: `Numbers can be rounded.`

When something is lost, `Enter` asks once more, in a `danger` question whose `Enter` says no, as running a `DROP` does. Otherwise it runs.

**What a failure leaves, and what cannot be undone**:

| | PostgreSQL | SQLite | MySQL, MariaDB |
| --- | --- | --- | --- |
| The change runs in | a transaction | a transaction | no transaction: each statement commits |
| After an error or `Ctrl+c` | nothing changed | nothing changed | nothing changed: each form writes one statement, which the server does wholly or not at all |
| After it has run | cannot be undone | cannot be undone | cannot be undone |

- On MySQL and MariaDB, **a form writes one statement that changes something**, with several parts when it needs them: `ALTER TABLE ... ADD COLUMN ..., ADD CONSTRAINT ...`. So there is no half of a change. A ticket that would need two has to say which one stays.
- When the connection is lost during the `COMMIT`, or during a statement that runs without a transaction, the message says that the table may have been changed. Before the `COMMIT`, the server undoes everything, and the message says that nothing was changed. The structure is read again in both cases.
- No form offers `CASCADE`, since the review could not say what goes with it. The server refuses, and its detail names what depends on the table.

**Waiting for others.** A change waits until nobody uses the table, and everybody who comes after waits behind it: one forgotten transaction could stop an application. So it gives up after 5 seconds, and nothing is changed: `public.orders is used by another session. Nothing was changed: try again later.`

- PostgreSQL has `SET LOCAL lock_timeout`, which ends with the transaction. MySQL and MariaDB wait for a year and for a day by default: they have `lock_wait_timeout` for the session, which is put back afterwards. SQLite already waits for 5 seconds.
- It limits the wait only, never the change itself, which takes the time it needs. `Ctrl+c` cancels it.

### Each engine

**PostgreSQL** writes one `ALTER TABLE` for all that a form changed, in `src/engines/postgresql/structure.ts`. A new name of a column is the exception: the server takes no other part beside it, so it is a second statement in the same transaction. It comes last, so that what was typed names the column as the table still has it.

- A type is changed without `USING` unless the field `Convert with` has an expression. We never add a cast: `USING note::varchar(3)` cuts the texts without a word, while the server alone refuses the first one that is too long. When it cannot convert, its hint says what to write in that field.
- When the type and the default both change, the old default is dropped before the type and the new one set after it. The server would have to convert the old one otherwise.
- A change of type gives the column the collation of its new type. So a column that had another one gets its `COLLATE` again, unless the user typed one.
- The server is asked for what goes with a column (`pg_depend`): its indexes, checks, foreign keys, unique constraints, statistics and sequence, each with its name. It is also asked for the names that are taken in the schema, for the old and the new type, and for how many partitions a table has.
- A change of type says when numbers or fractions of a second can be rounded, and when the time zone of the session decides. A timestamp that becomes a date loses its time of day: that is a loss, not a warning.
- A name of more than 63 bytes is refused, since the server would cut it without an error. A chosen name is cut before its end: `..._idx`.
- A foreign key needs both of its tables, so the message of a wait names the two: `public.orders or public.customers is used by another session.` The limit of 5 seconds is for each table.
- The review says what the server blocks: a type rewrites the table, `NOT NULL`, a check and a foreign key read all of it, and an index stops the writes. `CONCURRENTLY` and `NOT VALID` avoid it and are not in the forms: they are two lines to change after `e`.

**MySQL and MariaDB** share their code, in `src/engines/mysql/create-structure.ts`. Each has a `structure.ts` with its dialect.

- **Each change is one statement**, whatever the form. A column that the server numbers has to be a key, so a unique constraint comes with it when no key starts with it: `ADD COLUMN n int NOT NULL AUTO_INCREMENT, ADD CONSTRAINT orders_n_key UNIQUE (n)`.
- A column where only the name changes is renamed with `RENAME COLUMN`, from MySQL 8.0.3 and MariaDB 10.5.2 on. Views and triggers do not follow a new name, and break without an error until they run: the review says so, and for a column that is dropped too.
- `MODIFY COLUMN` and `CHANGE COLUMN` take a whole definition, and forget what it does not repeat: the comment, the collation, `ON UPDATE CURRENT_TIMESTAMP`. The catalog does not have all of it. So the definition is the one of `SHOW CREATE TABLE`, where only what the form changed is replaced. The collation is left out when the new type is not a text, or names its own.
  - What must not have moved since the form was opened is what `information_schema` says of this column. The whole statement would not do: it has the next number of `AUTO_INCREMENT`, which each new row changes.
  - JSON of MariaDB is a `longtext` with a check and a collation. Both go when the type changes, and the check follows a new name.
- A default that is an expression is written in parentheses, which the Structure tab does not show: `uuid()` becomes `(uuid())`. MySQL also needs them around any default of a `text`, a `blob` or a `json`.
- A server that is not strict cuts a text that is too long. So `STRICT_ALL_TABLES` is added to the `sql_mode` of the session, and the mode is put back as it was. This is for all that adds or changes something, since such a server also puts 0 where a NULL was, and MySQL then shortens an index that is too long. MariaDB shortens it in any mode, unless it is unique. Nothing is set when the mode is strict already, as it is by default. A number is still rounded, without an error, and the review says so.
- Dropping a column that is in an index with others is refused by us: both servers would shorten the index, which makes a unique key stricter. MariaDB only refuses it for a unique key. The message names the index to drop first.
- A check that MariaDB keeps in a column has the name of the column, and no statement drops it: the column is defined again without it.
- A foreign key is refused on a table that InnoDB does not store, such as one of MyISAM: the server answers that it is done, and forgets it.
- Before 8.0.16, MySQL reads a check and ignores it, and only 8.0.19 has `DROP CONSTRAINT`. The form of a check is refused before 8.0.19, rather than making a check that checks nothing or that cannot be dropped.
- `SET DEFAULT` is accepted by both servers for a foreign key. MySQL then refuses the delete, and MariaDB forgets it: the form does not have it.
- The name of a primary key is always `PRIMARY`, so another one is refused. A computed column of MariaDB cannot be `NOT NULL`.
- A wait that ends names each table that another session could hold (`structure-waits.ts`), since the server does not tell which one it was. Foreign keys decide, and not in the same way:
  - any change of MySQL also waits for the tables that reference the one that changes. It waits for those that it references when a foreign key is added or dropped, and when the table is renamed or dropped;
  - any change of MariaDB waits for the tables on both sides of its foreign keys, once a session wrote in them. Those that reference it are locked by InnoDB, which waits for 50 seconds by default whatever `lock_wait_timeout` says: `innodb_lock_wait_timeout` is then limited too, and put back;
  - more than three tables are counted rather than named: `shop.orders or one of the 4 tables that a foreign key links to it is used by another session.`

**SQLite** changes little in place: a name, a new column without a key, a column that nothing uses. Tables and indexes are created and dropped as they are elsewhere. This is in `src/engines/sqlite/structure.ts`, and what is written for a column, a constraint or an index in `structure-sql.ts`.

- A new name is followed by the foreign keys, the views, the triggers and the indexes that use the old one. With `legacy_alter_table`, they would keep the old one without an error, so a session that has it on loses it for the change.
- A table whose rows reference each other is dropped with `foreign_keys` off: SQLite deletes the rows first, and `RESTRICT` would refuse it.
- SQLite does not refuse to drop a table that a view or a trigger of another table names. The review says which ones can stop working.
- A default that is not a single value is written between parentheses, as SQLite wants it: the catalog gives `datetime('now')` for `DEFAULT (datetime('now'))`.
- A column is only numbered when it is the whole primary key and its type is `INTEGER`. Anything else is refused by us, since SQLite would say nothing and not number it.
- SQLite accepts a foreign key to columns that are no key, and then refuses each new row. So a new table with a foreign key ends with `PRAGMA main.foreign_key_check`, which refuses it at once.
- A column in a key or in an index is refused by us, with the name of the index. SQLite itself finds the checks, the computed columns, the views and the triggers that use it, and its message names them.

For anything else, **the table is created again** with its rows, in one transaction. **Not built yet** (TSQL-257): until then, these changes are refused with a sentence.

```sql
PRAGMA foreign_keys = OFF;
PRAGMA legacy_alter_table = ON;
BEGIN IMMEDIATE;
CREATE TABLE main.postuisql_new_orders (...);
INSERT INTO main.postuisql_new_orders (id, status, note) SELECT id, status, note FROM main.orders;
DROP TABLE main.orders;
ALTER TABLE main.postuisql_new_orders RENAME TO orders;
CREATE INDEX orders_note ON orders (note);
PRAGMA main.foreign_key_check(orders);
COMMIT;
PRAGMA legacy_alter_table = OFF;
PRAGMA foreign_keys = ON;
```

- The statement is the one that `sqlite_schema` keeps, where only the part that the form changed is replaced. Comments, collations, `STRICT` and `WITHOUT ROWID` stay as they were written. The indexes and the triggers are created again from their own statements.
- `foreign_keys` is off because `DROP TABLE` deletes the rows first, and with them those that reference them with `ON DELETE CASCADE`. `legacy_alter_table` is on because the new name is refused otherwise while a view reads the table. Both are put back as they were. The first one cannot be changed in a transaction, so they are around it. `Ctrl+c` ends the session, as for any statement of SQLite: the file is then opened again with its usual settings.
- The number of each row (`rowid`) is copied in a table that has no column for it, and the counter of `AUTOINCREMENT` is put back: it would give a deleted number again.
- A row of `foreign_key_check` that was not there before undoes everything, and the message counts them.
- The review says that the table is created again and that the file needs room for a second copy. The statistics of `ANALYZE` go with the old table.
- We always create again what `ALTER TABLE` of SQLite 3.53 would do in place (`NOT NULL`, a check): Node 24 can have an older SQLite, and one way is easier to prove than two.
- **Dropping a table that others reference is refused by us**, with the name of the foreign key. With `ON DELETE CASCADE`, SQLite would delete their rows without a word. With `foreign_keys` off, it would leave them without the rows they point to.
- Only the tables of `main` are changed. A virtual table, one with a temporary trigger and one of an attached file are refused, with the reason.
- A transaction that may write starts with `BEGIN IMMEDIATE`, as the review shows it. With a plain `BEGIN`, another program could write after our first read, and SQLite would then refuse the change without waiting for it.

Both of the last two read the definition again just before they run, SQLite inside its transaction. When another program changed the table since the form was opened, nothing runs and the message says to start again. PostgreSQL does not need it, since its statements only name what changes.

### What learns of the change

After a change, and after a failure that may have changed something:

- The catalog is read again. It is asked even when a read is on its way, since that one may have been sent before the change. The Schema panel, the Structure tab, the Relations tab and the completion all follow this read, as after `R`: none needs code of its own.
- The cursor of the Structure tab goes to what was added or renamed, and stays in its place after a drop.
- The rows of the table are dropped from every buffer that shows some: their columns may be gone. The Results tab says `public.orders has changed. R reads its rows again.` The buffer of a table where nothing was typed reads them by itself, the next time that the Results tab is shown and once the catalog was read. A query or a snippet never does, since it could write, and `R` asks first when it would.
- The buffer of a table that is dropped or renamed closes when nothing was typed in it, and stays as a scratch query otherwise. A renamed table is opened again under its new name when its buffer was on the screen. A new table is opened in the Structure tab. Both wait for the catalog, and open nothing when the user went elsewhere meanwhile.
- When nobody knows what was changed, as after a lost connection, no buffer closes.
- Each statement that changes something is recorded in the history of the profile, with its outcome, so that it can be found again for a migration. The settings and the transaction around it are not. When a plan stops, the history has what stays of it, then the statement that failed, and not what was undone.

### In the code

```ts
/** What a form asks for. Full literals, in the order of the type. */
type StructureChange =
  | { kind: "create-table"; relation: RelationRef; columns: readonly NewColumn[]; constraints: readonly NewConstraint[] }
  | { kind: "rename-table"; relation: RelationRef; name: string }
  | { kind: "drop-table"; relation: RelationRef }
  | { kind: "add-column"; relation: RelationRef; column: NewColumn }
  | { kind: "change-column"; relation: RelationRef; column: string; to: ColumnEdits } // null for what stays
  | { kind: "drop-column"; relation: RelationRef; column: string }
  | { kind: "add-index"; relation: RelationRef; index: NewIndex }
  | { kind: "drop-index"; relation: RelationRef; name: string }
  | { kind: "add-constraint"; relation: RelationRef; constraint: NewConstraint }
  | { kind: "drop-constraint"; relation: RelationRef; name: string; of: ConstraintKind }

/** The SQL of a change, and what to say before it runs. */
interface StructurePlan {
  readonly before: readonly string[] // settings, outside of the transaction
  readonly statements: readonly PlannedStatement[] // sql, and whether it changes something
  readonly check: string | null // a query that must give no new row, before the commit
  readonly after: readonly string[] // puts the settings back, also after a failure
  readonly transaction: boolean // whether `statements` and `check` are in one
  readonly unchanged: { readonly sql: string; readonly text: string } | null // what must not have moved
  readonly losses: readonly string[]
  readonly warnings: readonly string[]
  readonly inUse?: string | null // what to say when the wait for a lock ended: it names the tables
}

interface StructureRules {
  /** The fields of each form, their choices, the types to suggest, and the sentences for what is missing. */
  readonly offers: (server: ServerInfo) => StructureOffers // the version decides too
  readonly plan: (connection: Connection, change: StructureChange, table: TableParts | null, options?: StructureOptions) => Promise<StructurePlan>
}

type StructureResult =
  | { ok: true; warning: string | null } // when the settings could not be put back
  | { ok: false; message: string; statement: number | null; kept: number; error: ServerError | null } // which one failed, how many stay
```

All of them are in `src/core/structure.ts`.

- `Engine.structure` is a `StructureRules`, or null for an engine that has none yet: the actions then say `The tables of MySQL cannot be changed from forms. Write the statement in the SQL panel.` So each engine is a ticket of its own, and PostgreSQL goes first.
- `plan` can ask the server, as `readPlan` does, for what the catalog does not have. It changes nothing, and rejects with a `RefusedError` whose message is for the user.
- `DataService.changeStructure(connection, plan, { signal })` runs a plan, and gives how many statements stay when it fails. The drivers share one function for it, in `src/db/structure.ts`, which uses `Connection.transaction` or `execute`. It is refused on a read-only connection and in a transaction of the user, as `apply` is.
  - Each text of a plan is sent as one statement: the server refuses one that hides another.
  - `before` runs first, then `unchanged`, `check`, the statements and `check` again. A row counts when the first `check` did not give it.
  - `after` also runs after a failure and a cancel, each of its statements even when another one fails. It does not when the session is lost, since its settings went with it.
  - A cancel rejects when nothing was changed. When something stays, it is a failure that says how much.
  - When the `problem` of an error is `locked`, the message is the `inUse` of the plan, then `Nothing was changed: try again later.`
- `src/sql/fragment.ts` checks a piece of SQL that is typed, and `src/sql/table-statement.ts` finds the parts of a `CREATE TABLE`, for SQLite, MySQL and MariaDB. Both receive the dialect.
- The interface is in `src/ui/structure-changes/`. What it holds belongs to the connection that it was made on, and goes with it (`followConnection`). The review runs on that connection, never on "the one there is now".
  - Every key that changes a table starts with `startChange(app, table, open)`, or with null for a new table. It makes the checks of "Safety", reads the table, and calls `open` with a `ChangeBase`: the connection, what the engine offers, and the table.
  - `openChangeForm(app, base, form)` opens a form and leads to the review. `changeOf` makes the change from the values, or gives null when they change nothing.
  - `openStructureReview(app, base, change, back)` opens the review (`state.structureReview`), for what has no form such as a drop, or has a list of its own. `back` is what `Esc` does besides closing it. It receives why the engine refused the change or why it failed, and the form says it below its fields.
  - The review takes the keys as soon as the form closes, while the engine is still writing the SQL, so that a key typed meanwhile reaches no panel.
  - After a failure, `Enter` runs the SQL again, since nothing was changed. When the connection was lost or when something stays, it does not: the user goes back first.
  - Its box and its scrolling keys are those of the review of the queue: `drawScriptBox` and `Script` in `src/ui/review/`, and the context `component:review` around its own.
  - The review calls `followChange` and `recordChange` of `after-change.ts` once the plan ended: a form has nothing to do for "What learns of the change". Rows that were taken away leave a `RunFailure` that is `outdated`, which `R` and `readOutdated` read again.

### The command line

There is no new command. `postuisql query <profile> --write "ALTER TABLE ..."` already runs DDL on the four engines, with its exit codes, and an agent writes SQL better than it fills a form. `schema show` gives it the table before and after.

### Out of this version

- Views, triggers, functions, policies, sequences, enums, schemas and databases.
- Comments, collations, tablespaces, storage options and the order of the columns. What a table has of them is kept.
- Creating, attaching and detaching partitions, exclusion constraints, deferrable constraints, `CONCURRENTLY`, `NOT VALID`, `CASCADE`. A partitioned table is changed as any other, and the server says what it refuses there.
- Changing an index or a constraint, or renaming it.
- Moving a table to another schema, and copying a table.
- Several changes in one review, and migration files. `y` copies the SQL for the one that the user keeps.

### What it weighs

The executable has 0.34 MB left. **This feature needs about 0.9 MB, so it waits for room** (TSQL-235).

- 0.9 MB is about 2,950 lines of code at 300 bytes each. Without comments, tests and empty lines, the engine of SQLite weighs 340 bytes a line without its library, those of MySQL and MariaDB 240, and the whole app 300. So it is between 0.7 and 1.0 MB. About 0.4 MB of it is the interface, 0.2 what engines share and PostgreSQL, 0.15 MySQL and MariaDB, 0.15 SQLite.
- At rest it adds its actions, about 20 beside the 326 of today, and an empty state: less than 0.05 MB. This is an estimate and was not measured. Code is not counted in that memory.

### What was tried

Throwaway programs, on macOS arm64 only: PostgreSQL 18.7, MySQL 8.4.13 and MariaDB 11.8.10 on copies of the seed, and SQLite 3.54.1 with Node and 3.53.4 in a native executable.

- PostgreSQL undoes a new table, an index and a column together. It refuses a text that is too long without `USING`, and cuts it with a cast.
- MySQL and MariaDB keep a `CREATE TABLE` after `ROLLBACK`. An `ALTER TABLE` of two parts whose second one fails leaves neither. `MODIFY` lost the comment, the collation and `ON UPDATE`. A text was cut without `STRICT_ALL_TABLES` and refused with it. `1.6` became `2` in both modes.
- A table that another session reads made the three servers give up after the limit that was set: `55P03` for PostgreSQL, `1205` for the others. Cancelling a change on 1,000,000 rows took less than 0.1 s.
- SQLite created a table of 1,000,000 rows again in 0.3 s with Node and 0.5 s natively, through our own connection. Its index, its view and the rows that reference it stayed. Cancelled in the middle, the file was as before. `DROP TABLE` on a table that others reference with `ON DELETE CASCADE` did delete their rows.
- The screens above were drawn by the app on its sample data, with the forms and the keys of this design added for the drawing.
- Not tried: Linux and Windows, older versions of the servers, partitioned tables, a table larger than the memory, and two programs that change one table at the same time. The tickets of each engine have tests for what can be tested.

## Admin screens

Designed in TSQL-107. **Built**: `:sizes`, `:roles`, `:grants` and `postuisql schema sizes`, for the four engines, and `:sessions` for PostgreSQL, MySQL and MariaDB, which stops nothing yet: `x` and `dd` are still to come. Three questions about a server: who is connected and what they run, how much room things take, and who may do what.

They are two kinds of screen, not one:

- **Sizes, roles and grants are queries.** `:sizes`, `:roles` and `:grants` write a statement of the engine in the SQL panel and run it, as opening a table does. The rows are in the Results panel, where sorting, filtering, searching, copying, exporting and the chart already work. The user reads the SQL, changes it, or saves it with `:saveas`.
- **Sessions are a view over the panels**, `:sessions`. It acts on what it lists, it reads again by itself, and it must answer while the connection of the user is busy. A result can do none of these.

What was considered and dropped:

| Dropped | Why |
| --- | --- |
| A seventh panel | The numbers of the panels never change, and every layout that is written has six. A list that is looked at once a week would cost room every day |
| A results tab | A tab is about what is open in the buffer, and these are about the server |
| One view with three tabs over the panels | It would need its own sort, filter, search, copy and export, which the grid has |
| Reports that come with the program | A report is a file of the user, it hides SQL, and its SQL would depend on the engine. A user who wants the sizes in a report saves the statement as a snippet and adds it as a block |
| Sessions as a query, with keys on its rows | It would wait behind the statement that the user wants to look into. In a transaction, PostgreSQL gives the same list each time |
| A key for each of the four | They are rare. The commands are in the help and are completed by `Tab` |

### Sizes, roles and grants

| Command | What its rows are |
| --- | --- |
| `:sizes`, `:sizes tables` | the tables, the largest first, with their data, their indexes and both |
| `:sizes indexes` | the indexes, the largest first, with their table |
| `:sizes databases` | the databases of the server, or the file |
| `:roles` | the roles, or the accounts, and what they may do on the whole server |
| `:grants` | what each role was given on each object |

- The statement goes in a buffer of its own, named `sizes`, `roles` or `grants`. It runs at once, with the focus on the rows. Typing the command again opens another buffer: `R` is what reads again. Nothing in the queue or in another buffer changes.
- It is refused, with a message, without a connection, while a statement runs, and for another word after `:sizes`. In a transaction of the user, it runs in it. A report that is open is closed, as when a table is opened.
- The help writes `:sizes [kind]`, and its description names the three words. All of them in the usage would make the column of the keys wider for the whole help, and cut the descriptions at 80 columns.
- They only read, so a read-only profile runs them too, through its usual protection. Their cells are locked, as those of every system table.
- The three statements of `:sizes` start with `-- @chart hbar-stacked x=name y=total_mb`, so the Chart tab shows the share of each table.
- Every engine gives the same names to the columns that mean the same: `schema`, `name`, `total_mb`, `data_bytes`, `index_bytes`, `total_bytes`, `estimated_rows`. Megabytes are for the reader and the chart, and bytes are exact. A column that would mean nothing is left out: an index has `table` and no parts, and SQLite keeps no estimate of the rows.
- `:grants` has a row for each privilege, with `grantee`, `kind`, `schema`, `name`, `column`, `privilege` and `grantable`, so that a filter finds who may `DELETE`. `kind` says what `name` is. A schema or a database is in `name`, and `schema` is then NULL. What was given on a column has the kind `column`, with its table in `name`: `column` is NULL for every other kind.
- Nothing in a statement comes from what was typed: the word after `:sizes` chooses one of three texts. To see one role or one schema, filter the rows.

```
╭─ 1 Profiles ───────────╮╭─ 5 SQL · sizes ────────────────────────────────────╮
│ ● shop-local      repo ││   2 SELECT n.nspname AS schema, c.relname AS name, │
╰────────────────────────╯│   1   round(pg_total_relation_size(c.oid) / 104857 │
╭─ 2 Schema ─────────────╮│ 3   pg_table_size(c.oid) AS data_bytes,            │
│ ▾ public               │╰────────────────────────────────────────────────────╯
│   t customers     2.0k │╭─ 6  Results  Chart  Explain ───────────────────────╮
│   t order_items  50.0k ││ total_bytes ▼                                      │
│   t orders       20.0k ││   ◻   schema  name         total_mb    data_bytes  │
│ ▾ audit                ││   ◻   audit   events          118.4      79192064  │
│   t events        1.0M ││   ◻   public  order_items       5.2       3448832  │
│                        ││   ◻   public  orders            3.8       2818048  │
╰────────────────────────╯╰─────────────────────────────── row 1 of 12 · 7 ms ─╯
```

By engine:

| | PostgreSQL | MySQL, MariaDB | SQLite |
| --- | --- | --- | --- |
| Tables | `pg_table_size`, TOAST included, and `pg_indexes_size`. Each partition is a row, and their parent, which stores nothing, is not listed | `information_schema.tables`, for every database that the account sees. The numbers are those of the statistics, and the data of an InnoDB table is its primary key | `dbstat`, which reads every page of the file |
| Indexes | `pg_relation_size` | `mysql.innodb_index_stats`: InnoDB only. `PRIMARY` is listed, and holds the rows of its table. An account without the right to read that table gets the error of the server | `dbstat` |
| Databases | `pg_database_size`. NULL for one that the role may not connect to | the sum of their tables. Those that store nothing, or nearly, are left out: `information_schema`, `performance_schema` and `sys` | the file, and the part of it that `VACUUM` would give back |
| Roles | `pg_roles`, without those whose name starts with `pg_`, and the roles that each one is a member of | one row for each account, with the number of its privileges on the server | none |
| Grants | the database, the schemas, the tables, the views, the sequences and the columns, from their `acl`, or from the default one of the database. The owner, who may do everything, is not listed, and everybody is `PUBLIC` | the server, the databases, the tables and the columns, from `information_schema`. An account without rights on `mysql` sees its own only | none |

- On SQLite, `:roles` and `:grants` run nothing and say: `SQLite has no roles: who may read or write the file is decided by its permissions on the disk.` The help gives the same reason in place of the description (`Command.offered`).
- `:grants` lists what was given, not what follows from it: a superuser, the member of a role and the owner of a table can do more.
- `pg_total_relation_size` waits for a table that another session locks wholly, as `ALTER TABLE` does. `Ctrl+c` gives up, and `:sessions` shows who holds the lock.
- `dbstat` takes time in proportion to the file: 0.06 to 0.25 s for 90 MB. The process that holds the file does it, so the interface goes on.
- On MySQL and MariaDB, the privileges on the server have a row each: `GROUP_CONCAT` cuts what is longer than 1,024 bytes, and an account with all of them has more. `SHOW GRANTS` is never used, because MariaDB writes the hash of the password in it.

**Roles and grants are only read.** A form that creates a role has a password to handle, and the privileges differ more between the engines than anything else here. `CREATE ROLE`, `GRANT` and `REVOKE` are typed in the SQL panel, where the history already leaves out what holds a password.

### Sessions

`:sessions` lists the sessions of the server, the ones to look at first. At 80x24:

```
 ╭─ Sessions of shop-local ───────────────────────────────────────────────────╮
 │   id    user    database state             for  statement                  │
 │ › 8165  app_rw  shop     waits for 8151   12 s  UPDATE orders SET status … │
 │   8170  app_rw  shop     waits for 8165    9 s  UPDATE orders SET status … │
 │   8203  etl     shop     running         6 min  SELECT * FROM audit.event… │
 │   8151  ada     shop     in transaction 14 min  UPDATE orders SET total =… │
 │   8122  app_rw  shop     idle             40 s  COMMIT                     │
 │   8149  ada     shop     idle              3 s  SELECT * FROM public.orde… │
 │   8077  admin   postgres hidden                                            │
 │                                                                            │
 │                                                                            │
 │                                                                            │
 │ ────────────────────────────────────────────────────────────────────────── │
 │ checkout-api from 10.0.4.17 · connected 3 h ago · transaction for 12 s     │
 │ waits for a lock that 8151 holds                                           │
 │ UPDATE orders                                                              │
 │ SET status = 'paid'                                                        │
 │ WHERE id = 1042                                                            │
 │                                                                            │
 ╰─────────────────────────────────────────── 7 sessions · 2 wait · 15:04:12 ─╯
 NORMAL  shop-local › public.orders
 x cancel · dd end · Enter use · y copy · R refresh · . server · Esc close
```

At 160x50 the box has 120 columns, as the history, and the list also has the application. The empty rows are left out here:

```
╭─ Sessions of shop-local ─────────────────────────────────────────────────────────────────────────────────────────────╮
│   id     user     database   application       state              for  statement                                     │
│ › 8165   app_rw   shop       checkout-api      waits for 8151    12 s  UPDATE orders SET status = 'paid' WHERE id =… │
│   8170   app_rw   shop       checkout-api      waits for 8165     9 s  UPDATE orders SET status = 'void' WHERE id =… │
│   8203   etl      shop       nightly-export    running          6 min  SELECT * FROM audit.events ORDER BY happened… │
│   8151   ada      shop       psql              in transaction  14 min  UPDATE orders SET total = total WHERE id = 1… │
│   8122   app_rw   shop       checkout-api      idle              40 s  COMMIT                                        │
│   8149   ada      shop       PostuiSQL (you)   idle               3 s  SELECT * FROM public.orders                   │
│   8077   admin    postgres                     hidden                                                                │
│ ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────── │
│ checkout-api from 10.0.4.17 · connected 3 h ago · transaction open for 12 s · waits for a lock that 8151 holds       │
│                                                                                                                      │
│ UPDATE orders                                                                                                        │
│ SET status = 'paid'                                                                                                  │
│ WHERE id = 1042                                                                                                      │
╰───────────────────────────────────────────────────────────────────────────────────── 7 sessions · 2 wait · 15:04:12 ─╯
```

- The states are `waits for <id>`, `running`, `in transaction` (open, and nothing runs), `failed transaction`, `idle` and `hidden`. They are words, so nothing depends on a colour. The list is in that order, and the longest time first in each state. Several that hold a lock are written `waits for 8151 +2`, and below the line in full. Without any, as for a transaction that was prepared, it is `waits for a lock`.
- The columns are as wide as what is in them, up to a limit for the names. The application is only there from 100 columns in the box, and is always below the line. The database is only there from 65, so not at 60x16.
- The third of the rows below the line is about the session under the cursor, with the start of its statement. For a session that runs nothing, it is the last statement, and the line above says so: `runs nothing, and ran this last`. MySQL and MariaDB do not tell the last one, and it is `runs nothing`.
- A statement that seems to hold a password, by the rule of the history, is not shown, copied or opened: `(hidden: it seems to hold a password)` takes its place. A search does not find what it has.
- The processes of the server itself, such as the autovacuum of PostgreSQL, are hidden until `.` shows them, as the system schemas are.

| Keys | What they do |
| --- | --- |
| the keys of lists, `/` included | move, and search |
| `x` | cancel the statement of the session, after a question |
| `dd` | end the session, after a question. A count is refused: one session at a time |
| `Enter` | put the statement in the SQL panel, in a new buffer, and run nothing |
| `y` | copy the statement |
| `R` | read again now |
| `.` | show or hide the processes of the server |
| `Esc`, `q`, `Ctrl+c` | close |

**It has a connection of its own**, opened with the view and closed with it, to the same target with the same password and options (`state.session`).

- The connection of the user answers one statement at a time, and a statement that hangs is the first reason to open this view.
- In a transaction, PostgreSQL gives the list of its first reading again and again, which a test on PostgreSQL 18 confirmed.
- It costs one more session on the server while the view is open, and nothing otherwise. It is left out of the list.
- When it cannot be opened, as on a server that has no connection left, the one of the user is used if nothing runs in it and no transaction is open. The view says so. That is when sessions have to be ended. This is checked before each reading. Only `R` tries to open a second one again: the server has no room.

**It reads again every 2 seconds** after the last answer, never twice at once, with a limit of 10 s. The cursor stays on its session, and goes to the next one when it is gone. It waits while a question is open, so that what is confirmed is what was read, and while another connection is on the screen. A failure leaves the list as it was and is written in the border, with the time of the last one that worked.

It belongs to the connection, so it closes when another one takes its place (`followConnection`). It can be opened while a statement of the user runs.

What an account sees of the others:

| | Without the right | The right |
| --- | --- | --- |
| PostgreSQL | every session with its id, role, database and application, and nothing else: they are `hidden` | `pg_read_all_stats`, which `pg_monitor` includes |
| MySQL, MariaDB | its own sessions only, and neither transactions nor locks | `PROCESS` |

When something is missing, a line above the list says what and which right gives it, in the words of the engine: `Only the sessions of this account are shown, without their transactions. PROCESS shows all.`

### Cancelling and ending

`x` cancels what a session runs, and `dd` closes the session. Both act on the work of somebody else, so each one asks, every time, in a `danger` question: `Enter` alone answers no.

```
╭─ End session 8151 ─────────────────────────────────────────────────────────╮
│ Close session 8151 of ada on shop (psql from 10.0.4.31)? It has been in a  │
│ transaction for 14 min. Its open transaction is rolled back and its locks  │
│ are released. What it committed before stays. Its program can connect      │
│ again. This cannot be undone.                                              │
│                                                                            │
│ SELECT pg_terminate_backend(pid) FROM pg_stat_activity                     │
│ WHERE pid = 8151 AND backend_start = '2027-01-01 12:50:07.412000+00'       │
│                                                                            │
│                                      End the session   [ Leave it alone ]  │
╰────────────────────────────────────────────────────────────────────────────╯
```

- The question names the session, says what is lost, and shows the SQL exactly as it is sent.
- **It never stops something else than what was shown.** A number can be given to another session, and a session can go on to its next statement while the user reads.
  - PostgreSQL: the statement also compares `backend_start`, and to cancel, `query_start` and whether the statement still runs. It then finds nothing, and the message says that the session, or its statement, is over.
  - MariaDB: `KILL QUERY ID <number of the statement>` cancels that statement only. The list is read just before, because the server also accepts the number of a statement that is over, and does nothing.
  - MySQL has no such thing. The list is read once more just before `KILL QUERY <id>`, and nothing is sent when the statement is no longer the same. A statement that ends in the milliseconds between the two can still be followed by another one, which is then stopped. What is compared is the text and the second of its start, within one second, as MySQL tells no more to who only has `PROCESS`: the same text that runs again within that second passes for the same statement.
  - MySQL and MariaDB never give the number of a session again before they restart. `KILL CONNECTION <id>` also comes after a reading, which compares the account and the address: a pool of connections can lend a session to another account.
- A hidden session can be neither cancelled nor ended: nobody should confirm what they cannot see. So can none of the processes of the server, except what the server lets a role cancel, such as an autovacuum.
- `x` on a session that runs nothing says so, and that `dd` ends it. The session of the user in the list is refused too: `Ctrl+c` cancels its statement and `x` in Profiles closes it. It is known by `Connection.sessionId`, the number that the server gave at the login.
- What the server refuses for lack of a right is shown in its own words. Nothing else is tried.
- The message after it says what was asked, `Asked the server to end session 8151.`, and not that it is over: a session can take a while to undo its work. The list shows when it is gone.

**A read-only profile refuses both, before anything is asked.** The two actions have `edits: true`, so the check of `src/ui/capability.ts` refuses them and hides their hints. `SessionRules.stop` also refuses a connection whose target is read-only. The server would not: for PostgreSQL, `pg_terminate_backend` is no write, and works in a read-only transaction. Typed in the SQL panel, that call still works for a role that has the right, as "Architecture" says of a read-only connection.

What is undone and what stays:

| | `x`, cancel | `dd`, end |
| --- | --- | --- |
| PostgreSQL | the statement is undone. In a transaction, all of it fails, and its program has to roll it back | the open transaction is rolled back and its locks are released |
| MySQL, MariaDB | the statement is undone, and its transaction stays open with its locks | the open transaction is rolled back, which can take as long as it took to write. Rows written in a table without transactions stay |

Neither is in a transaction of ours, and `ROLLBACK` takes neither back. What the other session had committed always stays.

**SQLite** has no sessions: programs open the file by themselves, and it keeps no list of them. `:sessions` says it: `SQLite has no sessions: each program opens the file by itself. Close the program that holds it.`

### In the code

```ts
interface AdminRules {
  readonly sizes: SizeQueries // tables, indexes, databases
  readonly roles: AdminQuery
  readonly grants: AdminQuery
  readonly sessions: SessionRules | null // null for SQLite
  readonly withoutSessions: string // the sentence, when `sessions` is null
}

interface AdminQuery {
  readonly sql: string | null // one statement that only reads, with its `-- @chart` line if any
  readonly missing: string // the sentence, when `sql` is null
}

interface SessionRules {
  readonly list: (connection: Connection, options: RequestOptions) => Promise<SessionList> // and what the account cannot see
  readonly stopSql: (session: ServerSession, how: "cancel" | "end") => string
  readonly effect: (session: ServerSession, how: "cancel" | "end") => string // for the question
  readonly stop: (connection: Connection, session: ServerSession, how: "cancel" | "end") => Promise<boolean> // false: over already
}
```

- It is `Engine.admin`, in a file `admin.ts` of each engine, with the sessions in `sessions.ts`. It is in the `Engine` and not in the driver, as `readPlan` is: it only needs a `Connection`, and the fakes need no new service. MySQL and MariaDB share theirs.
- `src/ui` and `src/cli` name no engine and hold no SQL of a server. `ServerSession` has the same fields for all of them: id, start, user, database, application, client, state, seconds in that state and in the transaction, what blocks it, its statement, and what tells this statement from the next one. Its `origin` tells a program (`client`) from the server itself (`server`) and from a task of the server that can be cancelled (`server-task`): `.` shows the last two, whose `application` is what they do.
- `src/core/sessions.ts` has what every engine does the same way: `inSessionOrder` sorts a list, `whyNotStopped` gives the sentence of what nobody can stop, which the interface asks for before its question, and `checkStop` refuses it, and a read-only target, in `stop`.
- `SessionList.missing` is the line above the list, or null. The engine does not look for passwords in the statements: whoever shows one asks `hasPassword` of `src/sql/password.ts` first, as the history does.
- On PostgreSQL, a session whose `track_activities` is off is `hidden` too, and the line says so. One that waits for a prepared transaction has nothing in `blockedBy`, since no session holds the lock.
- `pg_blocking_pids` is only asked for sessions that wait for a lock, because it stops the lock manager of the server for a moment.
- `performance_schema.processlist` is read from MySQL 8.0.22 on, where the one of `information_schema` gives a warning. It is empty when `performance_schema` is off, and the other one is then read.
- On MySQL and MariaDB, one statement asks for everything, and the server refuses all of it when one right is missing. It is then asked again for less: first without the names of the programs and the locks of MySQL 8 (`SELECT` on `performance_schema`, which is off by default on MariaDB), then without the transactions of InnoDB (`PROCESS`). The limit of time of `list` counts for each of them.
- They tell less than PostgreSQL:
  - Neither when a session started nor the last statement of one that runs nothing: `startedAt` and `statement` are null.
  - On MySQL, the time of a session that runs nothing counts from the start of its last statement.
  - A transaction that has read and written nothing yet is not known, and the session is `idle`. So is one in a transaction, for an account without `PROCESS`: the question then says "a transaction that is open".
  - `blockedBy` is empty for a lock that is not of InnoDB, such as the one that `ALTER TABLE` waits for, for any lock on MySQL 8 without `performance_schema` or the right to read it, and on MariaDB when several transactions that only read could be the one: it gives them all the number 0.
  - The transactions are those of the last reading by anybody while it is less than 0.1 s old.
- The feature of the interface is `src/ui/sessions/`, and the three commands that open a query are in `src/ui/admin/`. Neither adds a field to `AppState` beside its state file. `state.sessions` is null while the view is closed: nothing of it exists before.
- The box, with the list above a line and the item under the cursor below it, is `drawListBox` of `src/ui/components/list-box.ts`, which the history draws too.

### On the command line

```
postuisql schema sizes  <profile> [--of tables|indexes|databases]
postuisql sessions list <profile> [--database <name>]
```

- `schema sizes` prints the rows of `:sizes`, without `total_mb`. Keys: `schema`, `name`, `table` (null except for an index), `data_bytes`, `index_bytes`, `total_bytes`, `estimated_rows`. One that means nothing for what is listed, or that the engine does not know, is null. An index only has `total_bytes`.
- `sessions list` prints the sessions, its own left out. Keys: `id`, `user`, `database`, `application`, `client`, `state`, `state_seconds`, `transaction_seconds`, `blocked_by` (a JSON list of ids), `started_at`, `statement`. A statement that seems to hold a password is replaced there too. What the account cannot see is a warning on stderr.
- Both take `--format table|json|csv`, only read, and work on a read-only profile. Nothing to list gives `[]` in JSON and `0`. An error of the server ends with `1`, a mistake in the command with `2`, a connection that fails with `3`, and `sessions list` on an engine without sessions with `4`.
- **No command cancels or ends a session.** A script can already do it, in the open, with `query --write` and the SQL of its server. Without somebody to read a question, a command would only make it easier to stop the wrong one.
- **Roles and grants have no command either**: `query` reads them, and their columns differ too much between the engines to be promised to scripts.
- `sessions` becomes a command, so a profile with that name is opened with `postuisql -- sessions`.
- The guide for agents may have 400 lines, and had 381 before these two. The lines of `v0.1.0` cannot change. So a command can be `brief`, as both are: the guide then has its usage and the names of its keys on one line, and its `--help` has the rest with the example. Each takes 4 lines.

### Left out of this version

- Creating and changing roles and grants, and what a role may do in the end, through its memberships.
- The members of the roles of MySQL and MariaDB. `SHOW GRANTS FOR` gives them, typed by the user.
- Ending several sessions at once, or those that match a rule.
- Bloat, indexes that nothing uses, statistics of statements (`pg_stat_statements`), replication, and the settings of the server.
- Graphs of the activity over time: nothing is kept between two readings.
- A view of the locks. Who waits for whom is in the list.
- Sizes beside each table in the Schema panel: they would be read for everybody at each connection.

## Several connections

This is the design of TSQL-112, and the tickets that build it are on its board. "What the user does", "What is on the screen" and "What happens behind" are built. The checks on every engine (TSQL-275) and the documents for users (TSQL-276) are not done yet.

Several profiles can be open at the same time. One of them is *on the screen*: the six panels are about it, and every key acts on it alone. The others stay connected *behind*, with all that they had: their tables, rows, text, queued changes, open report and focus. Going from one to the other sends nothing to a server and reads nothing again.

Whoever opens one connection sees no difference: same keys, same screens, same messages.

### What the user does

| Keys | What they do |
| --- | --- |
| `o` in Profiles | open the profile and keep the connections that are open. It is then on the screen |
| `Enter` in Profiles | on a profile that is open, go to it. On any other, replace the connection on the screen, as with one connection |
| `x` in Profiles | close the connection of the row, once several are open. Its text and its tables go with it |
| `gs`, `gS` | go to the next connection, or to the previous one, in the order in which they were opened. `2gs` goes to the second one |
| `:connect <name>` | go to that profile, or else open it as `o` does |
| `:connect` | list the open connections with what they are doing, and go to the one picked |

- **`Enter` still replaces.** Whoever goes through ten profiles in a day must not end with ten connections on ten servers, and each one costs memory. It is also what the hands know since `v0.1.0`.
- **`gs`, not `gc`.** `gs` does nothing useful in vim, and "s" is the session. `gc` is what vim uses for comments, which the editor may want. `gt` already goes through the buffers, and a digit alone is a count.
- `o` on a profile that is open goes to it: a profile is open once at most, and one that is connecting counts as open. With no connection at all, `o` does what `Enter` does, and so waits for the first connection while it opens.
- A connection opened with `o` is on the screen at once, while it connects, with the focus on Schema as when PostuiSQL starts on a profile. Going elsewhere meanwhile does not stop it. When it fails or is given up, it goes away and the one before is back. If something was typed there meanwhile, a question comes first. Whoever stays keeps the text in a place that is `not connected`: `gs` goes through it, `Enter` connects it, and `x` on a profile that is closed closes it.
- What was going on is where it was left: the focus, the zoom and the tab belong to the connection. The layout, the theme and the settings are those of the app, and do not change.
- `:db` replaces the database of the connection on the screen, as with one connection.
- `x` on a connection behind closes it from there. When it has something to lose, it comes on the screen first, so that the question is over what it is about.
- A profile that is open behind cannot be deleted. When it is renamed, its connection gets the new name.
- `:connect` first looks for an open connection of that name, then for a profile, that of the repository before that of the user.
- Nine connections can be open. A tenth is refused: `9 connections are open, which is the most. Close one with x in Profiles.`
- `o` has no hint until several are open, so that the hint line stays as it is. The help has all these keys.

### What is on the screen

These only appear once two connections are open:

- **The name of the connection** in the border of every panel that depends on it: after the title in Schema, Changes and SQL, and before the rest at the bottom of Results. `RO` follows that of a read-only one. When there is no room, the name is cut and never `RO`. It keeps at least half of what the title leaves, so a long name does not push out what is open. Profiles and Queries & reports are the same for every connection.
- **The status line** has the number of the connection after its name: `shop-local 1/2`. It stays when the name is cut.
- **Profiles** marks the one on the screen with `●`, those behind with `◐` (`@` in ASCII) and the closed ones with `○`. One more character, before `RO`, says what an open one is up to, the first of these that is true:

  | Mark | What it means | In the border, for the row of the cursor |
  | --- | --- | --- |
  | `?` | it has a question, which waits until it is on the screen | `waits for an answer` |
  | `…` | something is running | `running` |
  | `T` | a transaction is open | `transaction open` |
  | `~` | changes are queued | `2 queued` |

  The border also has the place of that connection, `2 of 2 · running`, which goes away when the words have no room. In ASCII, `…` would be drawn as the `~` of the changes, so what runs is `>` there. A question of the connection on the screen gives it no mark: it is there to be read.

- A connection from a URL, which no row stands for, has one at the end of Profiles while several are open. `y` saves it as a profile, as for the connection of a `.env` file.

At 80x24, `shop-local` is on the screen and `shop-prod` runs a statement behind:

```
╭─ 1 Profiles ───────────╮╭─ 5 SQL · shop-local · orders ──────────────────────╮
│ ● shop-local    ~ repo ││ 1   SELECT * FROM public.orders;                   │
│ ○ shop-staging    repo ││                                                    │
│ ◐ shop-prod  … RO user ││                                                    │
│                        ││                                                    │
│                        ││                                                    │
│                        ││                                                    │
│                        │╰────────────────────────────────────────────────────╯
│                        │╭─ 6  Results  Structure  Chart  Explain  Relations ─╮
│                        ││   ◻ id pk  customer_id fk  status      total  cur… │
│                        ││ ~ ◻  1064            19 →  refunded   348.54  EUR  │
│                        ││   ◻  1063            13 →  refunded   354.86  USD  │
╰────── 2 of 2 · running ╯│   ◻  1062            17 →  refunded   310.49  USD  │
╭─ 2 Schema · shop-local ╮│   ◻  1061            20 →  cancelled  484.51  EUR  │
│ ▾ public               ││   ◻  1060             3 →  refunded   346.25  EUR  │
╰────────────────────────╯│   ◻  1059            11 →  cancelled  396.07  USD  │
╭─ 3 Changes (1) · shop… ╮│   ◻  1058             4 →  paid       400.91  EUR  │
│ public.orders          ││   ◻  1057            10 →  paid       228.27  USD  │
╰────────────────────────╯│   ◻  1056             9 →  paid       365.85  EUR  │
╭─ 4 Queries & reports ──╮│   ◻  1055             8 →  refunded   177.76  EUR  │
│ ◇ pending-orders       ││   ◻  1054            22 →  paid        39.63  EUR  │
╰────────────── snippet ─╯╰────── shop-local · row 1 of 64 · id bigint · 0 ms ─╯
  NORMAL  shop-local 1/2 › public.orders  1 queued
 Enter open · / search · x disconnect · o open beside · n new · e edit · ? help
```

At 160x50, after `gs`. The rows in the middle are left out:

```
╭─ 1 Profiles ───────────────────╮╭─ 5 SQL · shop-prod RO · events ────────────────────────────────────────────────────────────────────────────────────────────╮
│ ◐ shop-local            ~ repo ││ 1   SELECT * FROM audit.events;                                                                                            │
│ ○ shop-staging            repo ││                                                                                                                            │
│ ● shop-prod          … RO user ││                                                                                                                            │
╰──────────── 1 of 2 · 1 queued ─╯│                                                                                                                            │
╭─ 2 Schema · shop-prod RO ──────╮│                                                                                                                            │
│ ▾ public                       ││                                                                                                                            │
│   t customers            12.4k │╰────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╯
│   t orders                1.0M │╭─ 6  Results  Structure  Chart  Explain  Relations ─────────────────────────────────────────────────────────────────────────╮
│ ▾ audit                        ││   ◻ id pk  actor         action      at                                                                                    │
│   t events               48.0M ││   ◻     1  ada           login       2026-12-28 17:04:11+00                                                                │
╰────────────────────────────────╯│   ◻     2  grace         update      2026-12-28 17:04:12+00                                                                │
╭─ 3 Changes · shop-prod RO ─────╮│   ◻     3  ada           logout      2026-12-28 17:09:40+00                                                                │
│ Nothing queued                 ││                                                                                                                            │
╰────────────────────────────────╯│                                                                                                                            │
╭─ 4 Queries & reports ──────────╮│                                                                                                                            │
│ ◇ pending-orders               ││                                                                                                                            │
╰────────────────────── snippet ─╯╰───────────────────────────────────────────────────────────────────── shop-prod RO · row 1 of ~48000000 · id bigint · 3 ms ─╯
  NORMAL  shop-prod 2/2 › audit.events   READ-ONLY   reader@db.example.com:5432/shop · PostgreSQL 18.1 · TLS
 Enter open · / search · x disconnect · o open beside · n new · e edit · y duplicate · dd delete · Tab next panel · + zoom · q quit · ? help
```

`:connect` opens this list:

```
╭─ Go to a connection ───────────────────────────────────╮
│ 1  shop-local (on the screen) · 1 queued               │
│ 2  shop-prod RO · running · audit.events               │
╰────────────────────────────────────────────────────────╯
```

Considered, and dropped:

- **A seventh panel, or tabs for the connections.** Profiles already lists them, and a strip would take a row from every screen for what most people never use.
- **The buffers of every connection in one strip**, as some clients do. The next buffer could then be on another server, and `Enter` would run a statement there. This is the accident to avoid.
- **Two connections side by side.** Each panel exists once in a layout. Two terminals do it today.
- **`Enter` that opens beside.** See above.

### What happens behind

- **Nothing new is sent.** A connection behind ends what was started on it, and begins nothing. A report that refreshes by itself waits until it is on the screen again, and then refreshes at once if its time has come. Counts of rows are given up, as when a buffer is left.
- **A statement goes on**, and so do an export, an import and the queue that is being applied. The result is in its buffer when the user comes back. Its message has the name of the connection: `shop-prod: UPDATE 3 in 5 ms`. An error stays until `Esc`, as any other.
- **`Ctrl+c` only cancels what runs on the screen.** To cancel the other one, go to it. When nothing runs here, `Ctrl+c` says so: `Nothing is running here. Go to shop-prod to cancel what runs there.` It then says how to quit, as with one connection.
- **A macro** that is played stops when its connection goes behind, as when the editor is left. One that is being recorded goes on when the connection is shown again.
- **A question waits.** When an export behind has to ask something, Profiles shows `?`, and a message says it once: `shop-prod asks a question. 2gs goes to it.` The message goes away once the question is on the screen. The question is never drawn over another connection: a `y` typed for one could answer the other.
- **Queued changes stay queued**, with their undo.
- **An open transaction stays open**, and can make others wait. Going away from it says so, once for each transaction: `shop-local still has a transaction open. Run COMMIT or ROLLBACK there, since others can wait for it.` Nothing is said of the transaction of an import or of changes being applied, which ends with them.
- **A connection that is lost** closes nothing, and the others do not notice. As with one connection, its next statement connects again, and a message says what the session lost: the transaction, the temporary tables, the settings. The rows, the text and the queue stay. When connecting again fails, the error is that of this connection alone.
- **Closing one** asks what quitting asks, for it alone: the text, the snippets, the changes and the transaction that would be lost. It is refused while a statement runs. The one that was on the screen before is then shown. When only one is left, `x` does what it does today: the panels stay, not connected, with the text.
- **Quitting** asks one question for all, over the connection on the screen, where each connection that would lose something has a line: `shop-prod: 1 unsaved snippet (pending), 2 queued changes, an open transaction.` With more than three of them, the names of the texts are left out, so that nine fit at 80x24. Nothing is rolled back nor dropped before the answer.
  - To save writes the snippets of each connection, which comes on the screen for that: when a file was changed by another program, the question is over its own text.
  - To review the changes goes to the first connection that has some.
  - With one connection, the question is the one of `v0.1.0`.
- **The same snippet** can be open in two connections. Each has its own text, and saving one follows the rules of a file that another program changed. When it is renamed or deleted in one, the other follows: it has the new name, or its text is a scratch query. A report that is open in another connection is not renamed nor deleted, and the message says where it is.
- `state/session.json` remembers the connection that was on the screen last. The others are not opened again.

### By engine

Every engine can have several connections, and two of different engines can be open together. So there is no capability to add: what is on the screen asks its own engine, as today.

| | PostgreSQL | MySQL, MariaDB | SQLite |
| --- | --- | --- | --- |
| What one more costs to the server | a process, one of `max_connections` | a thread, one of `max_connections` | nothing: a process on this machine, of 4.3 MB |
| What a transaction left open holds | the rows that it wrote; `VACUUM` may not clean what changed since it began | the rows that it wrote; an `ALTER` of any table that it read waits | once it wrote, the whole file: every other writer is refused after 5 s |
| What ends it without us | `idle_in_transaction_session_timeout`, when it is set | `wait_timeout`, 8 hours by default | nothing |
| What is undone when its connection closes | all of it | all of it, except what DDL committed and what is in tables without transactions | all of it |
| What a read-only one relies on | `BEGIN READ ONLY` around each statement | an XA transaction around each statement | a connection that is opened to read |

- A server that has no room for one more refuses it. That is an error of the connection that opens, and the others stay.
- Two profiles can lead to the same database, one of them read-only. They are two sessions: each sees what the other committed, after `R`.
- Two profiles can be the same SQLite file. They wait for each other as two programs do, and the message is the same.

### Nothing written for one reaches another

The danger is not a read-only profile, whose server refuses what should not reach it. It is a change meant for one writable database that runs on another one with the same tables. Five things prevent it. The first makes it impossible in the code, and the others do not rely on it.

1. **No code can ask which connection is on the screen.** Each connection has an `App` of its own, with its own state, actions and keymap. Work that starts gets that `App`, and keeps it over every `await`: there is no other to find. Only the shell knows which one is drawn and gets the keys.
   - The other way was to keep one state and exchange its fields, as buffers do. `src/ui` has more than 300 places that wait for something or start work. After each of them, `state.session.connection` could be another server. That is unlikely to go wrong, not impossible.
2. **The queue knows its connection.** Each connection that opens has a number, never used again. The queue and the review take it, and `applyReview` refuses when it is not that of the connection it is about to write to. This must never happen, and a test makes it happen.
3. **The server refuses.** A read-only profile has a session that only reads, whatever our code sends to it: see "By engine".
4. **Keys follow what is seen.** Changing the connection drops the keys typed so far, so a `d` typed on one is never completed on another. Only a key of the user changes what is on the screen, never the end of some work, except that a connection that could not open gives its place back.
5. **A test for every action.** It opens two connections, runs each registered action on the first with the services slowed down, goes to the second before the answer, and lets it end. Every call must have gone to the first, and the state of the second must be as it was. It reads the list of the actions, so a new one is covered without being added.

What writes still shows its SQL first, in the review of its own connection, whose border has the name. A copy of rows is pasted in the connection that it comes from: `p` in another one says so. Text goes anywhere, since the user reads it before running it: the register of the editors and the clipboard are shared.

### In the code

- **A workspace** is a connection and all that is about it: an `App` with its `AppState`, its keymap, its commands, and the work that it runs. There is always one, connected or not. It keeps its state when it connects, disconnects or changes its database, as today.
- **The shell** (`src/ui/shell.ts`) has the list of the workspaces and the one on the screen. It draws it, and gives it the keys and the mouse. `createApp` still creates both, and its `state` is always that of the first workspace: in the native build, a copy of an object whose `state` changes would keep the old one. `everyWorkspace` visits the one on the screen first. `test/boundary.test.ts` refuses an import of the shell from anything but `src/ui/app.ts`.
- **A state belongs to a connection unless it says otherwise.** A `<name>.state.ts` that exports `shared = true` is one object that every workspace has. To forget it gives a feature one state for each connection, which can surprise and cannot mix two servers. `npm run generate` writes the shared ones as `readonly` fields, so none can be replaced in one workspace only.

  | Shared | Of a connection |
  | --- | --- |
  | `commandLine`, `panelSizes`, `profiles`, `queries`, `registers`, and two new ones: `passwords` (what the user answered about the keychain) and `connections` (what Profiles and the status line show of each) | everything else: `session`, `buffers`, `run`, `queue`, `changes`, `review`, `schema`, `completion`, `report`, `history`, `parameters`, `copy`, `messages`, `lastSession`... |
  | | the fields of the shell: `profile`, `open`, `editor`, `grid`, `tab`, `focus`, `recentPanels`, `zoomed`, `mode`, `busy`, `dialogs`, `searching`, `notifications` |

- `settings` and `theme` are in each workspace. The shell gives those in force to the workspace that comes on the screen: they can only change there, and no other is drawn.
- **No getter that reads a shared object.** It was tried: with accessors in the literal of the state, scriptc copies objects all over the interface (101 warnings, which `check:native` refuses) and the program weighs 4 MB more. Shared objects that are only passed by reference give no warning.
- **A feature** reaches its connection by the `App` it is given, `app.state.session.connection`, as today. What it may ask about the rest:
  - `state.connections.items`: for each open connection its number, its name, its row in Profiles, whether it is read-only, its mark, and what `:connect` says of it. No state, no connection.
  - `app.workspaces`: `open()`, `show(id)` and `close(id)`. `open()` gives the `App` of the new one, to connect it.
  - `app.isShown()`, for a timer that must wait behind. `Feature.show` is called when a workspace comes back on the screen, to do what waited.
  - `app.everyWorkspace(visit)`, for what really is about all of them: quitting, a snippet whose file changed, a profile that is renamed. `test/boundary.test.ts` lists the folders that may call it.
- `Feature.start` and `stop` are called once. `Feature.open` and `close` are called for each workspace: what follows a connection (`followConnection`) moves there.
- A message of a workspace behind goes to its own `state.notifications`. Before each frame the shell moves it to the one on the screen, with the name before it. So no feature has to know where it is. `:messages` has those of the connection on the screen, and those that were moved there.
- Services do not change: they already take the connection as an argument.

### The command line

It has nothing to add. Each command opens the one connection that it needs and closes it, and a script that works on two databases runs two commands, at the same time if it wants. `postuisql` still takes one profile. The guide for agents does not change.

### What it costs

Measured with a throwaway program, compiled on macOS arm64, which opened several connections of the interface, 5 at most. Linux and Windows were not measured.

| | Memory |
| --- | --- |
| One connection to the seed, as today | 8.1 MB. The guard measures 8.6 MB in PostuiSQL itself |
| Each one more | 1.1 MB: 0.3 MB for the interface (state, actions, keymap), the rest for the client and the catalog of the seed |
| Each one more on a database of 1,000 tables with 10 columns | 6 MB, nearly all of it the catalog. Measured on SQLite, whose catalog has the same shape |
| Each one more on a small SQLite file | 0.5 MB, and 4.3 MB for its process |
| The rows of a connection behind | what they took on the screen: they stay in memory |

- **The memory at rest of the guard must not move.** It has one connection, and the first workspace holds what the app holds today. A ticket that makes it grow is wrong.
- **A measure of its own.** `npm run bench` gets "Memory with a second connection", with a budget of 12 MB in all on the seed, where about 9.7 MB is expected. `v0.1.0` has nothing to compare it with, so it is not in the reference and raises no tolerance.
- Creating the state and the actions of one more connection takes about 1 ms, so `gs` and `o` stay far below a frame.
- Closing a connection should free its memory for the next one, but the system does not get it back at once: when 4 of 5 connections were closed, the program still took 12.4 MB.
- **The executable** grows by about 0.25 MB: some 1,200 lines, at the 190 bytes a line that MySQL and MariaDB took. 0.34 MB were left when this was written, which other features want too. The steps that change nothing on the screen move code rather than add some. The others wait for the ticket that wins room back.

### Out of this version

- The same profile open twice, such as on two of its databases. Duplicate the profile.
- Two connections on the screen at the same time, and comparing or copying rows between them. `:export` and `:import` do the second.
- Opening again all that was open the last time, and several profiles on the command line.
- Running one statement on several connections.
- A name or a colour that the user gives to a connection.

### Order of the steps

The first four change nothing that a user can see, and leave both guards green.

1. The shell and the workspace are two things, and there is one workspace.
2. A state says whether it is shared.
3. Features follow each workspace, and the shell can hold several. No key opens a second one.
4. The queue and the review have the number of their connection.
5. The keys and the commands.
6. The names, the marks and the status line.
7. What happens behind: questions, reports, transactions, closing and quitting.
8. The same checks for every engine, and the measure of the memory.
9. The documents.

## Backups

Designed in TSQL-236. What finds a tool, runs it and keeps its file is built (TSQL-277), and PostgreSQL uses it (TSQL-278). There is no command yet. A backup is one file with a whole database, made by a command that a scheduler can run. It only reads the database.

```sh
postuisql backup run shop --to ~/postuisql-backups --keep 14
```

### What was decided

- **A command, not a daemon.** PostuiSQL runs, writes one file and ends. When it runs is the work of the system: cron, launchd, a systemd timer, the Task Scheduler of Windows, or a workflow of GitHub Actions.
- **A backup is complete, or it says that it is not.** There are two kinds, and the user chooses:
  - `complete`, the default: everything that the account can read in the database. It is made by the tool of the server (`pg_dump`, `mysqldump`, `mariadb-dump`), or by SQLite itself.
  - `tables`, only with `--kind tables`: the tables, their rows and what PostuiSQL can read of them, without any tool.
- **One kind never replaces the other by itself.** When the tool is missing or too old, `complete` fails, and the message says what to install and that `--kind tables` exists. A scheduler often has a shorter `PATH` than a shell: with a silent replacement, a backup that was complete by hand would have no function, trigger or policy each night, and nobody would know before the restore.
- **We do not write our own complete dump.** It needs every kind of object of every version. A trial of ours on the seed had two faults in its first version: it did not create a domain, so nothing could be restored, and it forgot where the sequences were, so the restored tables looked right and refused the next insert.
- **The format is the one that the tools of each server restore best**, rather than one for all of them: see "Each engine".
- **No `restore` command.** Restoring writes, in a database that often has something already, and the tools do it well. `docs/backups.md` gives the commands, and the tests run them.

### What it must never do

- Write to the server, be it a temporary table. A read-only profile can therefore be backed up.
- Delete or replace a file that it did not make, or that changed since: see "Keeping".
- Leave a file that looks like a backup and is not one. The file gets its name only once it is whole and was read again.
- Show, log or write a password, or put it in the arguments of a program.
- Use a connection less safe than that of the profile: see "The tool".
- Ask a question, or install something in the scheduler of the system.

### The command line

| Command | What it does |
| --- | --- |
| `backup run <profile>` | makes a backup |
| `backup list [profile]` | lists the backups made on this computer, the newest first |
| `backup schedule <profile> --at <HH:MM>` | prints what the scheduler needs, and installs nothing |

`backup run` has these flags:

| Flag | Meaning |
| --- | --- |
| `--to <folder>` | where to write, `~/postuisql-backups` by default. It is created when it is missing |
| `--keep <n>` | then remove the oldest backups, and keep this many, at least 1. Without it, nothing is removed |
| `--kind complete\|tables` | see "What was decided" |
| `--schema <name>` | only this schema. Can be repeated. Refused (`4`) by an engine without schemas |
| `--tool <path>` | the program to run, instead of looking for it |

- Stdout has one row: `profile`, `database`, `engine`, `kind`, `file`, `bytes`, `seconds`, `made_by` (`pg_dump 18.6`), `server`, `started_at` and `removed`, the list of the files that `--keep` removed.
- `backup list` has `profile`, `scope`, `database`, `kind`, `file`, `bytes`, `made_by`, `started_at` and `state`: `there`, `missing` or `changed`. A script finds in it how old the last backup is.
- `backup schedule` takes the flags of `backup run`, `--every hour|day|week` (`day` by default) and `--for launchd|cron|systemd|schtasks|github`: the usual one of the system by default. It gives one row for each thing to do: `path`, where to put a text, or null, `text`, and `command`, what to run then, or null. As a table, it is a text to read and copy.
- The three take `--format table|json|csv`, as every command does.
- Exit codes:

  | Code | When |
  | --- | --- |
  | `0` | the backup is made. A file that `--keep` could not remove is only a warning on stderr |
  | `1` | no backup: the tool is missing, too old or failed, the disk is full, the file could not be read again, or a table stayed locked for a minute |
  | `2` | the command line is wrong |
  | `3` | the server cannot be reached, or refused the login |
  | `4` | refused: the account cannot see everything, the tool cannot follow the encryption of the profile, or the engine has no such backup |

- What the tool says goes to stderr. When it fails, its own sentence comes first, then ours.
- `Ctrl+c` and the signal that ends a program stop the tool, and remove the part that was written.

### One backup, step by step

1. Find the profile and its password, as every command does, and connect with our own client. What is wrong there is said in our words, with `3`. Read the version of the server.
2. Find the tool and ask for its version.
3. Write in a hidden folder beside the target, `.<name>.<random>.tmp`, that only the user can open. `VACUUM INTO` refuses a file that is already there, so its permissions cannot be set before: those of the folder protect it.
4. Read the whole file again: see "Checked" below.
5. Give the file its permissions (`0600`), wait until it is on the disk, and move it to its name.
6. Write it in the list, then apply `--keep`.

- **The name** is `<profile>-<UTC time>` and the extension of its format: `shop-20270101T030000Z.dump`. The time is in UTC because an hour comes twice at the end of summer time. In the name of the profile, what is not an ASCII letter, a digit, `.`, `-` or `_` becomes `_`. A name that is taken gets `-2`.
- **Nothing large is in memory.** `pg_dump` and SQLite write their file themselves. What we compress comes in parts of 1 MB.

### Keeping

- `state/backups/<name>.jsonl`, in the user scope, has one line for each backup that was made, and one when it is removed. The name of this file is made as that of a history, with a hash of the scope, the repository and the profile. It never has a password.
- `--keep` only looks at the files of this list. One is removed when it has the same profile, database, kind, schemas and folder, and still has the size and the time of change that were written. A file that is not in the list, or that changed, stays, whatever its name.
- So two computers that write in one shared folder each remove their own. Without the list, as on a new machine, nothing is removed: a full disk is better than a lost backup.
- It happens only after the new backup is in place, so a night that fails removes nothing.
- A hidden folder that a killed backup left is in the list too, from its start. The next backup of the profile removes it once it is a day old.

### Each engine

| | PostgreSQL | MySQL | MariaDB | SQLite |
| --- | --- | --- | --- | --- |
| Made by | `pg_dump` | `mysqldump` | `mariadb-dump` | SQLite, in our process for files |
| File | `.dump`, the custom format, compressed | `.sql.gz` | `.sql.gz` | `.db`, a database |
| One moment for all the rows | `REPEATABLE READ, READ ONLY` | `--single-transaction`, for InnoDB | the same | one read transaction |
| Checked | `pg_restore` reads it to its end | the last line of the tool, and the sum of gzip | the same | `PRAGMA quick_check` |
| Restored with | `pg_restore` | `gunzip -c ... \| mysql` | `gunzip -c ... \| mariadb` | a copy of the file |
| Not in it | roles, tablespaces, other databases | accounts, other databases | the same | nothing |

- **PostgreSQL.** The custom format leaves the choices to the restore: one schema, one table, without the owners, several at a time. `pg_restore -f -` gives its SQL. `pg_restore --list` is no check: it accepts a file that was cut. Reading it all refuses one that was cut, and one with a single wrong bit in the rows, which have a sum. The definitions, at the start of the file, have none: of 150 wrong bits there, `pg_restore` took 127.
  - `pg_restore` is the one beside `pg_dump`. It is looked for before the backup starts.
  - `--schema` takes a pattern, so each name is in quotes. With `--strict-names`, a schema that is missing makes the backup fail; otherwise it would only be left out when another one is there.
  - `pg_dump` must be of the major version of the server or a later one: it refuses a newer server. An older one in `PATH` is passed over for a later one elsewhere.
  - It takes `--lock-wait-timeout`, of a minute. Without it, a backup would wait for ever behind a table that somebody locked.
  - While it runs, it holds `ACCESS SHARE` on every table. Reading and writing go on, but an `ALTER TABLE` waits for its end, and what comes after that one on the same table waits too. So a backup is for a quiet hour.
- **MySQL and MariaDB.** The options are `--no-defaults` first, so that no `~/.my.cnf` changes what is saved, then `--single-transaction --quick --routines --events --triggers --hex-blob --no-tablespaces`, and `--set-gtid-purged=OFF` for MySQL only.
  - **An account that cannot see the triggers gives a dump without them**, with the code 0 and `Dump completed`: this was seen on both servers. So the privileges are read first. Without `TRIGGER`, `EVENT`, `SHOW VIEW` and the right to read the routines, the backup is refused (`4`), and the message has the `GRANT` to run.
  - Tables that cannot be rolled back (`Relation.withoutRollback`), such as those of MyISAM, are not of the same moment as the others. A warning names them. A table that is altered meanwhile makes the backup fail.
  - Each engine only takes its own tool: in some systems `mysqldump` is that of MariaDB, and `--version` tells them apart.
- **SQLite.** `VACUUM INTO` copies the file through a connection of its own, opened to read, which runs this statement and nothing else. That of a read-only profile has no room to attach a file and cannot do it, and keeps that lock. The source does not change by a byte, except that the two files of the WAL mode can appear beside it, as for any reader. Without that mode, a program that wants to write waits for the end of the copy.
- An engine without backups says it in a sentence: `PostuiSQL cannot back up a <engine> database yet.`

### The tool

- **Where it is looked for**: `--tool`, then `PATH`, then the usual folders, which the engine gives: those of Homebrew, `/usr/lib/postgresql/*/bin`, `C:\Program Files\PostgreSQL\*\bin` and the like. The first one that is recent enough is used. `backup schedule` writes the whole path of the one it found.
- **What it receives**: fixed arguments of ours, and the host, port, user and database apart. For PostgreSQL they are `PG*` variables: in an argument, a database named `a=b` would be read as a connection string. Nothing typed by the user becomes an option.
- **Its environment** is made from nothing: `PATH`, what the system needs, and the variables of the connection. So `PGOPTIONS` or `PGSERVICE` of the user change nothing.
- **The password** is in a variable of this one program, `PGPASSWORD` or `MYSQL_PWD`. It is not in its arguments, which everybody can list, nor in a file. The same user and the administrator can read it while the tool runs, on most systems. MySQL says that `MYSQL_PWD` will be removed one day: `mysqldump` 8.4 and 9 accept it. On macOS and Linux, `--defaults-file=/dev/stdin` works too and can take its place. Windows has no such file.
- **Encryption** is that of the profile, or nothing: a mode that the tool does not have is refused (`4`), never weakened.
  - `verify-full` without authorities means those of the system for us, and the file `~/.postgresql/root.crt` for libpq: it receives `sslrootcert=system`, which needs `pg_dump` 16. libpq refuses this value with `verify-ca`, so that mode needs the `sslrootcert` of the profile.
  - libpq also reads files of the home directory by itself: `~/.postgresql/root.crt`, with which `require` refuses a certificate that we accept and `prefer` goes on without encryption, a client certificate, and the pgpass file. It is given the name of a file that is not there in place of each.
  - `PGGSSENCMODE=disable`: with a ticket of Kerberos, libpq would use that encryption, and check no certificate.
  - A `channel_binding` of the profile needs `pg_dump` 13, since an older one ignores it.
  - A `pg_dump` that is too old for one of these is passed over, as for a server that is newer. When there is no other, it is an error (`1`) that says which version to install.
  - The tools of MySQL and MariaDB check a certificate against a file only.

### Passwords when nobody is there

`docs/backups.md` has to say this, and `backup schedule` says what applies to the profile.

- The password is looked for where every command looks: the keychain, then `PGPASSWORD`, then pgpass, or `MYSQL_PWD` for MySQL and MariaDB. There is no new place, and nothing is ever written for the user.
- A keychain belongs to an open session. On macOS it was seen not to answer at all while the screen was locked (TSQL-227). PostuiSQL waits for a minute, then goes on with the other places.
- So for PostgreSQL, a backup at night needs a line in the pgpass file, which is the file of PostgreSQL itself and that only the user can read. For MySQL and MariaDB, the scheduler has to give `MYSQL_PWD` from the place where it keeps secrets.
- The account should be one that only reads. In PostgreSQL, one with `pg_read_all_data` made a complete dump of the seed. Row security can refuse it some tables: `pg_dump` then fails, and never leaves rows out in silence.
- A backup has everything that the database has, hashes of passwords included, and is not encrypted. The file is for its owner only. Where it is copied is up to the user.

### Schedules

| `--for` | What is printed | A run that was missed |
| --- | --- | --- |
| `launchd` | a property list for `~/Library/LaunchAgents`, and its `launchctl bootstrap` | asleep: runs at wake. Off: waits for the next time |
| `systemd` | a service and a timer of the user, and `systemctl --user enable --now` | `Persistent=true` runs it at start |
| `cron` | one line for `crontab -e` | is lost |
| `schtasks` | one `schtasks /create` | is lost, unless the task is changed |
| `github` | a workflow with `schedule`, and the secret to create | can be late when GitHub is busy |

- Every path is whole: PostuiSQL, the tool, the folder, and `--project-dir` for a profile of a repository. Each text is escaped for where it goes: a `%` is a line break in cron, and a specifier in systemd.
- On macOS, a program started by launchd or cron may not read or write in `Documents`, `Desktop`, `Downloads` or iCloud without a permission. The default folder is none of these, and a `--to` inside one is a warning.
- On Linux, the timers of a user stop when they log out, unless `loginctl enable-linger` was run. The text says so.
- The workflow of GitHub gives the password as `PGPASSWORD`, from a secret, to a profile of the repository. The times are in UTC. It installs the `pg_dump` of the version of the server, and keeps the file as an artifact of the run. **It is for a private repository only**: in a public one, other people can download the artifacts, and GitHub stops the schedule after 60 days without activity.

### Supabase

Read in the documents of Supabase on 2027-01-01. Nothing here was tried on a project yet: the ticket that writes `docs/backups.md` has to.

- Supabase makes a daily backup for the Pro, Team and Enterprise plans, and keeps it 7, 14 and up to 30 days. It tells the users of the Free plan to export their data themselves. Objects of Storage are in no backup of the database, ours included: only their names are.
- **Which address.** `pg_dump` needs a session, so it takes one of these two:

  | | Host | Port | User | Network |
  | --- | --- | --- | --- | --- |
  | Direct, which Supabase recommends for `pg_dump` | `db.<project>.supabase.co` | 5432 | `postgres` | IPv6, unless the project pays for IPv4 |
  | Session pooler | `aws-<n>-<region>.pooler.supabase.com`, to copy from the project | 5432 | `postgres.<project>` | IPv4 |

  The machines of GitHub have IPv4 only, so they need the session pooler. The port 6543 is the pooler by transaction, and cannot be used.
- `sslmode=verify-full` needs the certificate that the settings of the project give, as `sslrootcert`. `require` encrypts and proves nothing.
- **Which schemas.** All of them are saved: `auth` has the accounts that the tables of `public` point to, and a file cannot give back what it left out. What is chosen is what is restored. A new project already has `auth`, `storage` and the others, so the documents restore `public` whole, then the rows of `auth` alone. When the account cannot read a schema, `pg_dump` names it, and `--schema` says what to take.
- The code never names Supabase. The documents do.

### In the interface

`:backup [folder]` makes a complete backup of the database in use. It is there for what comes before a risky change. It has no default key, no panel and no tab.

At 80x24:

```
╭─ 1 Profiles ───────────╮╭─ 5 SQL · orders ───────────────────────────────────╮
│ ● shop-local      repo ││ 1   SELECT * FROM public.orders;                   │
│ ○ shop-staging    repo ││                                                    │
│ ○ shop-prod    RO user ││                                                    │
│                        ││                                                    │
│                        ││                                                    │
│       ╭─ Back up shop-local ─────────────────────────────────────────╮       │
│       │ Everything in the database shop, as it is now, made by       │───────╯
│       │ pg_dump 18.6. It only reads, and you can go on working       │tions ─╮
│       │ meanwhile.                                                   │  cur… │
│       │                                                              │  EUR  │
│       │ › Folder  ~/postuisql-backups                                │  USD  │
╰───────│                                                              │  USD  │
╭─ 2 Sch│ The file will be shop-local-20270101T200100Z.dump.           │  EUR  │
│ ▾ publ╰──────────────────────────────────────────────────────────────╯  EUR  │
╰────────────────────────╯│   ◻  1059            11 →  cancelled  396.07  USD  │
╭─ 3 Changes ────────────╮│   ◻  1058             4 →  paid       400.91  EUR  │
│ Nothing queued         ││   ◻  1057            10 →  paid       228.27  USD  │
╰────────────────────────╯│   ◻  1056             9 →  paid       365.85  EUR  │
╭─ 4 Queries & reports ──╮│   ◻  1055             8 →  refunded   177.76  EUR  │
│ ◇ pending-orders       ││   ◻  1054            22 →  paid        39.63  EUR  │
╰────────────── snippet ─╯╰─────────────────── row 1 of 64 · id bigint · 0 ms ─╯
  INSERT  shop-local › public.orders  postgres@localhost:5432/shop
 Enter accept · Esc cancel
```

While it runs, then once it is done:

```
  NORMAL  shop-local › public.orders  postgres@localhost:5432/shop
 i edit · o new · ? help   ⠙ Backing up shop-local · 8.4 MB 3 s · Ctrl+c cancel

 Backed up everything in shop:
 ~/postuisql-backups/shop-local-20270101T200100Z.dump (13 MB in 4 s).
  NORMAL  shop-local › public.orders  postgres@localhost:5432/shop
 i edit · o new · dd delete · Space select · / find · f filter · ? help
```

At 160x50, the same dialog is in the middle of the screen, and both lines have room for everything. These are its rows 20 to 29, then the last two rows while it runs, and the status line once it is done:

```
│                                ││   ◻  1055   ╭─ Back up shop-local ─────────────────────────────────────────╮5"}  2026-12-26 09:11:00+00  2026-12-24 01…+00 │
│                                ││   ◻  1054   │ Everything in the database shop, as it is now, made by       │1"}  NULL                    2026-12-24 18…+00 │
│                                ││   ◻  1053   │ pg_dump 18.6. It only reads, and you can go on working       │2"}  NULL                    2026-12-23 06…+00 │
│                                ││   ◻  1052   │ meanwhile.                                                   │3"}  NULL                    2026-12-23 04…+00 │
│                                ││   ◻  1051   │                                                              │7"}  NULL                    2026-12-22 01…+00 │
│                                ││   ◻  1050   │ › Folder  ~/postuisql-backups                                │0"}  2026-12-24 09:57:00+00  2026-12-22 06…+00 │
╰────────────────────────────────╯│   ◻  1049   │                                                              │5"}  2026-12-24 09:04:00+00  2026-12-22 13…+00 │
╭─ 3 Changes ────────────────────╮│   ◻  1048   │ The file will be shop-local-20270101T200100Z.dump.           │1"}  2026-12-23 09:22:00+00  2026-12-21 03…+00 │
│ Nothing queued                 ││   ◻  1047   ╰──────────────────────────────────────────────────────────────╯5"}  2026-12-23 09:26:00+00  2026-12-21 08…+00 │
│                                ││   ◻  1046            12 →  shipped    147.81  EUR       {"qty":4,"sku":"CB-07"}  2026-12-22 09:12:00+00  2026-12-20 03…+00 │

  NORMAL  shop-local › public.orders  postgres@localhost:5432/shop · PostgreSQL 18.1
 i edit · o new · dd delete · Space select · / find · f filter · K whole value · [ ] tabs · ? help         ⠙ Backing up shop-local · 8.4 MB 3 s · Ctrl+c cancel

  NORMAL  shop-local › public.orders                         Backed up everything in shop: ~/postuisql-backups/shop-local-20270101T200100Z.dump (13 MB in 4 s).
```

- With a folder after the command, there is no form.
- The tool has a connection of its own, so statements run meanwhile. Queued changes and those of an open transaction are not in the backup, and the form says so when there are some.
- It removes no file: only `--keep` does, and it is not here. The backup is in `backup list`, unless the connection came from a URL, which has no profile.
- Quitting while it runs asks first, in the question that there is for the rest.
- When nothing can make the backup, a dialog says what to install, before any form.

Dropped: a panel or a tab, which would take room on every screen for what runs at night; a list of the backups, which `backup list` gives; a key, since `:backup` is rare; the age of the last backup in the Profiles panel, since the file can be on another machine.

### The kind `tables`

For those who cannot install a tool. It is built last, and only after the complete one is used.

- It is a `.sql.gz` of `INSERT` statements, which any client can run. `COPY` is faster to restore, but only `psql` reads it, and who has `psql` has `pg_dump`. So it does not wait for the COPY tickets.
- It has the schemas, the enums and the domains, the tables with their columns, defaults, keys and checks, the rows, where the sequences are, the indexes, the foreign keys and the views, in this order.
- Its first lines say what it does not have: functions, triggers, policies, roles, privileges, comments, extensions and other types. The command says it on stderr too. Before it writes anything, it refuses a table that uses one of those types, and a default or a check that calls a function of the database, since the file could not be restored.
- Its last line says that it is whole.
- The rows come from a portal, in one transaction of one moment: a new option of `Connection.transaction`, `snapshot`. It is `REPEATABLE READ, READ ONLY` for PostgreSQL, with `ACCESS SHARE` on the tables, and `WITH CONSISTENT SNAPSHOT, READ ONLY` for MySQL and MariaDB.
- SQLite does not have this kind: its complete one needs no tool.

### In the code

```ts
/** `EngineDriver.backups`, and `Services.backups`, which sends each call to the engine of the target. */
interface BackupService {
  /** What would make the backup, or a `RefusedError` or an `Error` that says why nothing can. */
  prepare(connection: Connection, request: BackupRequest, options?: RequestOptions): Promise<BackupPlan>
  /** Writes the file and reads it again. When it rejects, nothing is left at the path. */
  write(plan: BackupPlan, password: string | null, path: string, options?: BackupOptions): Promise<void>
}

interface BackupRequest {
  readonly kind: "complete" | "tables"
  readonly schemas: readonly string[] // empty for all
  readonly tool: string | null // that of `--tool`
}

interface BackupOptions {
  readonly signal?: AbortSignal
  readonly onProgress?: (bytes: number) => void // the last call has the whole size
  readonly onWarning?: (message: string) => void // what the tool said of a backup that it made
}

interface BackupPlan {
  readonly target: ConnectionTarget
  readonly kind: "complete" | "tables"
  readonly madeBy: string // "pg_dump 18.6"
  readonly tool: string | null // its whole path
  readonly schemas: readonly string[] // empty for all
  readonly extension: string // ".dump"
  readonly warnings: readonly string[]
}
```

- What differs is in `src/engines/<name>/backup.ts`. What is shared, finding a tool, running it, compressing and the list of the files, is in `src/config/`. The UI and the CLI name no tool and no engine.
- An engine writes a backup with two functions, one inside the other:

  ```ts
  await createWholeFile(path, async (file) => {
    const said = await runBackupTool({ program, args, variables, password, folder: dirname(file), signal })
    // then it reads the file again
  }, { signal, onProgress })
  ```

  - `createWholeFile` (`src/config/backup-file.ts`) makes the hidden folder, gives a file in it whose name is in ASCII, and moves it to its name. To never replace a file, it first creates an empty one under the name, which fails when there is one, then renames over it. A hard link would take one step, but some disks have none.
  - `runBackupTool` (`src/config/backup-tool.ts`) takes the password apart from the arguments and the other variables. It is the only one that writes it in the environment, and it replaces it with `***` in what the tool says. Nothing can see a password that an engine puts in `args`: never do it.
  - When it is stopped, the tool has 2 seconds to end by itself. The call only rejects once it is gone.
- `findTool` runs `--version` of each program of the name, in `PATH` then in the usual folders, until one is recent enough. The engine reads the version. In a usual folder, one `*` stands for a part of a name, and the latest version comes first.
  - A folder of `PATH` that depends on the current one, such as `.`, is passed over on every system: this program receives a password, and PostuiSQL is started inside repositories.
  - The name of a program after `--tool` is looked for in `PATH`. Only a path can lead to the current folder.
  - `WantedTool.variables` are given to it with `--version`. The `pg_dump` of Debian is a program that starts the one of a version: the newest when `PGHOST` is set, and that of the local server otherwise.
- On Windows, Node and scriptc add what the system needs to the environment of every program, such as `SystemRoot` and `TEMP`.
- A target behind an SSH server is refused by `Services.backups` until an engine can use its tunnel: without it, the tool would give the password to another server.
- `gzipSync` compresses, one part of 1 MB after the other: gzip files put end to end are one gzip file. It adds 0.05 MB to a small program, and the streams of `node:zlib` 0.47 MB. `biome.json` should refuse those.
- SSH tunnels: a tool can only use a tunnel that listens on `127.0.0.1`. With `verify-full`, `PGHOST` keeps the name of the server and `PGHOSTADDR` has the address of the tunnel.

### Measured

On macOS arm64, with the seed (1,077,347 rows, most of them in `audit.events`), by throwaway programs. Linux and Windows were not tried.

| What | Time | File | Memory |
| --- | --- | --- | --- |
| `pg_dump`, custom format | 1.2 s | 13 MB | 20 MB |
| `pg_restore` in an empty database | 0.8 s | | |
| `pg_restore`, to check the file | 0.1 s | | |
| Kind `tables`, native program | 2.2 s | 14 MB | 26 MB |
| Its restore with `psql` | 6.4 s | | |
| `VACUUM INTO`, 89 MB, native program | 0.7 s | 89 MB | 9 MB |
| Compressing 89 MB that a program writes, native program | 1.3 s | 23 MB | 18 MB |
| `mysqldump` and `mariadb-dump`, whose seed is smaller | 0.2 s | 0.7 MB | |

- After `pg_restore`, every table had the same rows, and `pg_dump --schema-only` gave the same 687 lines on both sides, without the lines of `pg_attver`, an option that the development server writes on columns by itself.
- The dumps of `mysqldump` and `mariadb-dump` were restored too, with the same rows, tables and triggers. Compare the rows as texts: `CHECKSUM TABLE` of MySQL differs for `customers`, whose rows and definition read the same.
- **Size.** The engines of MySQL and MariaDB weigh about 190 bytes for each line of their source, and that of SQLite 270 without its library. The complete kind needs about 1,300 lines, so 0.25 to 0.35 MB, and 0.05 MB for gzip. The kind `tables` needs about 600 more, 0.12 to 0.16 MB. Only 0.34 MB is left under the budget, so this waits for the room that TSQL-235 wins back.
- **Memory at rest.** Nothing is read or kept before a backup starts: it should not change.

### Not in this version

- A `restore` command, and a restore that is tried by itself after each backup.
- Encrypting the files, and sending them elsewhere (S3, SFTP). The folder can be one that another program copies.
- Several databases in one file, the roles of the server, and backups of only what changed.
- Installing a schedule, and a message when one fails: the exit code is for the scheduler.
- The objects of Supabase Storage.

## SSH tunnels

Decided in TSQL-108. Connections go through the tunnel since TSQL-294; the field of the form, the dialog of `ssh` and the rest of Windows are in the tickets after it. A profile can name the SSH server that leads to its database. PostuiSQL then runs the `ssh` program of the system, which forwards a port of this machine, and its own clients connect to that port.

```toml
[profiles.shop-prod]
host = "db.internal"      # as the SSH server sees it
database = "shop"
user = "ada"
sslmode = "verify-full"
ssh = "bastion"           # a Host of ~/.ssh/config, or [user@]host[:port]
```

### What the user sees

One field more in the form of a profile, "SSH server", after "SSL mode". It fits at 80x24, and a form that is too high for the terminal scrolls already. At 80x24:

```
╭─ 1 Profiles ───────────╮╭─ 5 SQL ────────────────────────────────────────────╮
│ ○ shop-local      repo ││ 1                                                  │
│ ○ shop-staging    repo ││                                                    │
│ ○ shop-prod    RO user ││                                                    │
│       ╭─ New profile ────────────────────────────────────────────────╮       │
│       │ Paste a postgres:// URL to fill the form.                    │       │
│       │                                                              │       │
│       │   Name        shop                                           │───────╯
│       │   Host        db.internal                                    │───────╮
│       │   Port        5432                                           │       │
│       │   Database    shop                                           │       │
│       │   User        ada                                            │       │
╰───────│   Password    asked when connecting                          │       │
╭─ 2 Sch│   SSL mode    ‹ prefer ›                                     │       │
│ No tab│ › SSH server  bastion                                        │       │
╰───────│   Read-only   ‹ no ›                                         │       │
╭─ 3 Cha│   Save in     ‹ the repository (…/shop/.postuisql) ›         │       │
│ Nothin╰──────────────────────────────────────────────────────────────╯       │
╰────────────────────────╯│                                                    │
╭─ 4 Queries & reports ──╮│                                                    │
│ ◇ pending-orders       ││                                                    │
╰────────────── snippet ─╯╰────────────────────────────────────────────────────╯
  INSERT  not connected
 Tab next field · Ctrl+t test connection · Enter accept · Esc cancel
```

Connecting looks as it does today, with the same label and `Ctrl+c`. A dialog comes only when `ssh` cannot go on without the user:

```
╭─ 1 Profiles ───────────╮╭─ 5 SQL ────────────────────────────────────────────╮
│ ○ shop-local      repo ││ 1                                                  │
│ ○ shop-staging    repo ││                                                    │
│ ○ shop-prod    RO user ││                                                    │
│                        ││                                                    │
│                        ││                                                    │
│                        ││                                                    │
│       ╭─ Could not connect to shop-prod ─────────────────────────────╮───────╯
│       │ bastion did not accept a login without a question. ssh can   │───────╮
│       │ ask it in the terminal: a passphrase, a password or a code.  │       │
│       │ PostuiSQL does not see the answer.                           │       │
│       │                                                              │       │
╰───────│ [ Answer in the terminal ]   Close                           │       │
╭─ 2 Sch╰──────────────────────────────────────────────────────────────╯       │
│ No tables yet          ││                    ▀█▀▄██▄▄▄▀█▀                    │
╰────────────────────────╯│                      ▀ ████ ▀                      │
╭─ 3 Changes ────────────╮│                        ▀██▄█▀                      │
│ Nothing queued         ││                                                    │
╰────────────────────────╯│                                                    │
╭─ 4 Queries & reports ──╮│                                                    │
│ ◇ pending-orders       ││                                                    │
╰────────────── snippet ─╯╰────────────────────────────────────────────────────╯
  NORMAL  not connected
 y yes · n no · Tab other button · Enter accept · Esc cancel
```

At 160x50 both are the same boxes, in the middle of the screen. Rows 14 to 34 of the form, the rest being empty or as in "Layout":

```
│                                ││                                                                                                                            │
│                                ││                                                                                                                            │
│                                ││                                                                                                                            │
│                                ││                                                                                                                            │
│                                ││             ╭─ New profile ────────────────────────────────────────────────╮                                               │
│                                ││             │ Paste a postgres:// URL to fill the form.                    │                                               │
│                                ││             │                                                              │                                               │
│                                ││             │   Name        shop                                           │                                               │
│                                ││             │   Host        db.internal                                    │                                               │
│                                ││             │   Port        5432                                           │                                               │
│                                ││             │   Database    shop                                           │                                               │
│                                ││             │   User        ada                                            │                                               │
╰────────────────────────────────╯│             │   Password    asked when connecting                          │                                               │
╭─ 3 Changes ────────────────────╮│             │   SSL mode    ‹ prefer ›                                     │                                               │
│ Nothing queued                 ││             │ › SSH server  bastion                                        │                                               │
│                                ││             │   Read-only   ‹ no ›                                         │                                               │
│                                ││             │   Save in     ‹ the repository (…/shop/.postuisql) ›         │                                               │
│                                ││             ╰──────────────────────────────────────────────────────────────╯                                               │
│                                ││                                                                                                                            │
│                                ││                                                                                                                            │
│                                ││                                                                                                                            │
```

- "Answer in the terminal" leaves the interface, as the external editor does (`lendTerminal`), and starts `ssh` again, which asks by itself. The interface comes back when the tunnel is open, when `ssh` gives up, or after `Ctrl+C`.
- A connection that goes through a tunnel has `SSH` beside `TLS` where the connection is described. They are two things: `TLS` is between PostuiSQL and the database, `SSH` stops at the SSH server.
- No new key, command or panel. Testing a connection (`Ctrl+t`), `:db`, the cancel of a statement and the reconnection go through the tunnel, and the user has nothing to start or to stop.

Considered and dropped:

- **A panel or a list of tunnels.** A tunnel has no life of its own: it opens for a connection and ends with the last one.
- **Fields for the user, the port and the key of the SSH server.** Three more rows do not fit at 80x24. `ada@bastion:2222` says the first two. The path of a key belongs to one person, and a profile of the repository is shared: `~/.ssh/config` and the agent are where `ssh` looks already.
- **A prompt of ours for the passphrase.** PostuiSQL would hold a secret that it does not need, and the questions are not always the same: a code, a key to touch, a host key to trust.
- **An option in the URL.** No other program reads one, and `postuisql <url>` has no name to remember it by. A connection that needs a tunnel is a profile.

### The profile

- `ssh` is optional: `bastion`, `ada@bastion`, `bastion.example.com:2222` or `ada@[2001:db8::1]:2222`. A `Host` of `~/.ssh/config` brings its address, user, port, key and jumps (`ProxyJump`): PostuiSQL reads none of them, `ssh` does.
- `host` and `port` are those that the SSH server sees: `localhost` is then the SSH server itself. When that one runs Windows and the database only listens on 127.0.0.1, write `127.0.0.1`: its forward to `localhost` closes. Messages, the keychain and the check of the TLS certificate keep them.
- The value is checked when the file is read, and refused with the file, the line and the key like any other. The user and the host take letters, digits, `.`, `_` and `-`, and `+` and `@` for the user, and never start with `-`; an IPv6 address is in brackets. A cloned repository can bring a profile, and `ssh` and the commands of `~/.ssh/config` must never take its text for an option or for a command. With `ssh`, `host` follows the same rule.
- `ssh` with a `host` that is a path is refused: a Unix socket is on this machine.
- In memory it is `ConnectionTarget.ssh`, a text, absent without a tunnel. Whatever copies or compares a target keeps it, as for `engine`.
- `connect` of `createServerServices` opens the tunnel of a target that has it, and refuses when it does not open, before anything is sent: without its tunnel, the password would go to what this machine calls by the name of the host.
- There is no key for a password or a passphrase, and a profile that has one is refused as today.
- A pgpass entry for `localhost` or a loopback address is not used through a tunnel: it has the password of a server of this machine. `PGPASSWORD`, the keychain and the other entries are, such as one for any host (`*`).
- Older versions refuse a profile with `ssh`, as any key they do not know, and load the others.

### By engine

| Engine | Tunnel |
| --- | --- |
| PostgreSQL, MySQL, MariaDB | Yes, TLS inside the tunnel included. A cancel (`CancelRequest`, `KILL QUERY`) goes through the same tunnel |
| SQLite | No: a file is read from a disk. Its form has no such field |

- `"ssh"` is one of the `ProfileRules.fields` of an engine, which is all that the interface and the command line ask. Nothing in `src/ui` or `src/cli` names an engine.
- A SQLite profile with `ssh` is refused: "profiles.notes.ssh has no use here, because a SQLite file is opened on this machine. Run postuisql on the server that has the file, or copy it." `docs/files.md` and `docs/faq.md` say it too.
- A tunnel does not count as TLS. What is between the SSH server and the database stays in the clear without it, so the rule of `allow_cleartext_password` does not change.

### How it works

```sh
ssh -v -N -T -a -x -S none -o BatchMode=yes -o ExitOnForwardFailure=yes \
    -o ConnectTimeout=10 -o ServerAliveInterval=30 \
    -L 127.0.0.1:<free port>:<host>:<port> [-l <user>] [-p <port>] -- <SSH server>
```

- **One process for each tunnel**, shared by the connections that have the same `ssh`, `host` and `port`, and counted. It ends with the last of them.
- `-L` rather than `ssh -W`, which gives the connection on the input and the output of the process. `-W` needs no port, but each cancel would be another login on the SSH server, with its questions, and the native executable cannot use TLS on anything but a socket (`tls.connect`, SC2020).
- **Ready** is the line `Entering interactive session.` once `Local forwarding listening on 127.0.0.1 port <free port>` was there. `ssh` writes the second one before it takes the port, also when it then fails to: a quick client is refused. The first one alone is not enough either: with `ProxyJump`, the `ssh` of the jump writes it too, before the tunnel has its port. No client connects before the tunnel is ready, so another program that took the port gets nothing. When the port is taken, another one is tried, 3 times at most.
- `-S none` leaves the shared connections of the user alone (`ControlMaster`): a forward would stay in them after PostuiSQL. `-a` and `-x` forward neither the agent nor X11. `StrictHostKeyChecking` is never set: the choice of the user stands.
- **The client is given a route, not another target.** `SessionOptions.route`, which the clients of PostgreSQL and MySQL take, is a `Route`: its `port(signal)` gives the local port, and opens the tunnel again when it has ended, as that of a `HeldTunnel` does. A client asks it once for each session and each cancel, before its own limit of time starts, so that a cancel and a reconnection find the tunnel of the moment. The target keeps the name that the messages say and that TLS checks. When nothing answers on the port that a route just gave, the message is "The tunnel to db.internal:5432 closed before it was used. Try again."
- **A route is given back by the connection that was opened through it**, once its session is closed: `Route.close`. When no connection opens, whoever opened the route does it. `Route.refusal` says why the way did not lead to the server: a client asks it when its connection closes before the login, at the first try and at each reconnection, and tells that reason rather than its own. Both are optional: a route that has nothing to say or to end leaves them out.
- `src/ssh/` has the code, which only imports `src/core`, Node, and `src/config/programs.ts` to start `ssh`. `src/services.ts` gives `createTunnelOpener` to `createServerServices`, and nothing of it is created before the first tunnel. Engines know of a route, and nothing of `ssh`: their `connections` are a `SessionService`, which only connects.
- `ConnectionService.openTunnel(target, { asks, signal })` opens a tunnel and holds it until `close()`. It gives null for a target without `ssh`. The interface holds it from the first try to the end of the login, so that a prompt for the password of the database does not make `ssh` ask twice. The command line does not need it: `connect` opens the tunnel by itself.
- **For another program that we run**, such as `pg_dump`, `openTunnel` also gives the `port` of 127.0.0.1, which listens until `close()`. `pg_dump` takes `PGHOSTADDR=127.0.0.1` and that `PGPORT`, and keeps the real name in `PGHOST` for TLS. `mysqldump` and `mariadb-dump` have no such pair: with `verify-full`, they would check the name `127.0.0.1`, so that backup is refused.
- **Several connections** can use the same tunnel, and each only gives back what it opened. So a tunnel ends with its last connection, as if it was of that connection, and a second connection to the same server, for a list of sessions for example, asks nothing again. Two databases behind one SSH server have two tunnels. The dialog of `ssh` belongs to the `App` of its connection: behind, it waits.
- **It never stays behind.** Without care, `ssh` outlives a native program that is killed.
  - On macOS and Linux, it is started by `/bin/sh`, which becomes `ssh` and leaves a reader on a pipe of ours: when PostuiSQL disappears, the pipe closes, and the reader ends `ssh`.
  - On Windows, a native program puts `ssh` in a job object (`CreateJobObjectW`, `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`), which the system ends with the program. Node needs nothing: its children end with it. The bindings go in the manifest of `scripts/native-calls.ts`, which gives one to scriptc today.
- `Ctrl+C` in a program that has the terminal, such as the external editor, does not reach the tunnel: `ssh` ignores it, except when it was started to ask, and then until its end. On macOS and Linux, the shell sets it before it becomes `ssh` (`trap '' INT`). Windows needs another way, which its ticket finds: nothing was tried there.
- While `ssh` runs, a timer wakes the event loop, as for the other programs we run (`src/config/run-tool.ts`).

### Errors

`BatchMode` makes `ssh` fail rather than ask. What it wrote decides the sentence. The technical lines stay out of it, and a cause that we do not know shows the last line of `ssh`.

| `ssh` says | The user reads |
| --- | --- |
| the program is not there | The ssh program was not found. Install OpenSSH, or remove the SSH server of the profile. |
| `Could not resolve hostname` | ssh does not know bastion. Check the name in the profile, or add it to ~/.ssh/config. |
| `connect to host … refused`, `timed out`, `No route to host` | bastion does not answer. Check its address, its port and your network. |
| `Host key verification failed`, for a new key | ssh does not know the key of bastion yet. The interface offers to answer in the terminal, where `ssh` shows the key. |
| `REMOTE HOST IDENTIFICATION HAS CHANGED` | The key of bastion is not the one that ssh knows. Another machine may be answering. Ask who runs it before you remove the old key with `ssh-keygen -R`. Never offered to be accepted. |
| `Permission denied` | bastion refused the login. The interface offers to answer in the terminal. |
| `open failed: … refused`, name not known | bastion cannot reach db.internal:5432. The host and the port are those that the SSH server sees. |
| `administratively prohibited` | bastion does not allow tunnels to db.internal:5432. Ask who runs it. |

- On the command line, nothing is asked: the two that could be say to run `ssh bastion` once, or to add the key to the agent with `ssh-add`. The exit code is `3`.
- When the far side refuses, our client only sees a connection that closes. `connect` then waits for the line of `ssh`, half a second at most, and prefers its reason. The SSH server of Windows gives none, it only closes. Then the sentence is: "bastion opened the tunnel, then db.internal:5432 closed it or could not be reached. The host and the port are those that the SSH server sees."
- **A tunnel that closes** is a lost connection: "The connection to the server was lost. Try again." The next statement opens the tunnel and the session again, without a question. When `ssh` needs an answer then, the message says to connect to the profile again, where the dialog is.
- **Cancel** while the tunnel opens ends `ssh`, unless another connection uses it. The 10 seconds of our clients start once the tunnel is ready. The tunnel has 30 seconds, and no limit while `ssh` asks.

### Safety

- The feature sends no SQL. A read-only profile is as read-only through a tunnel, and the checks at login are the same.
- A lost tunnel is a lost connection for the server too: PostgreSQL, MySQL and MariaDB roll back the open transaction. MySQL and MariaDB keep what a DDL statement committed on the way. When the connection is lost during `COMMIT`, nobody knows whether it was done, and the message says so, as today.
- While the tunnel is open, the other programs of this machine can reach its port, as with `ssh -L`: they still need a login of the database. A Unix socket would be more private, but Windows would need another way, and its file stays behind.
- A forward that `~/.ssh/config` has for this server opens too: the option that clears them clears ours.
- Nothing that `ssh` writes is kept or logged beyond the sentence shown. Its debug lines have the paths of keys.

### Command line

- No new command. Every command that takes a profile goes through its tunnel.
- `profiles list` and `profiles show` have a key more, `ssh`, after `engine`: `null` without a tunnel. Keys may be added, never renamed or removed.

### Systems

- macOS and Linux have `ssh`, or a package for it. Windows 10 and later have `OpenSSH Client`, an optional feature which is usually installed. The first `ssh` of `PATH` is used: the one of Git for Windows works too.

### Budgets

- **Size:** 0.25 to 0.45 MB, when 0.37 MB are left under 24 MB. A prototype of 230 lines, joined to the whole program, added 0.116 MB on macOS arm64 (23.632 to 23.748 MB), which is 500 bytes for a line. The whole program has 270 for a line, and the feature takes 800 to 900. So it may not fit, and the ticket that joins it to the program waits for TSQL-235.
- **Memory at rest:** no difference could be measured with the same prototype (8.67 MB with it, 8.72 MB without, the middle of 18 values each, which vary by 0.4 MB). The guard connects without a tunnel. `ssh`, and the small shell that watches it, are other processes: the guard does not count them.
- **Time:** nothing without a tunnel. With one, the login on the SSH server comes first: 50 to 170 ms on the same machine on macOS and Linux, 0.1 to 1.1 s on a busy Windows runner, and several round trips on a real network. Queries were as fast in the tunnel as out of it: 1,000,000 rows in 449 to 627 ms natively, and 460 to 596 ms without.

### Tests

- On every system, `test/helpers/fake-ssh.ts` takes the place of `ssh`: `test/tunnels-native.test.ts` connects clients of PostgreSQL and MySQL through it, with Node and natively.
- On macOS and Linux, the integration tests use the `ssh` of the system and a real server: the service `ssh` of `docker-compose.yml`, where `postgres` and `mysql` are names that this machine does not know. `startSshServer` of `test/helpers/ssh-server.ts` starts a container of its own for each test file, which ends with it, and after an hour if the test was killed. It makes the keys, and an `ssh` with a configuration of its own: nothing in the `~/.ssh` of whoever runs the tests is read or written. `test/helpers/ssh-checks.ts` has what every engine must do.
- On fakes, `FakeConnections.tunnelProblem` is why `ssh` cannot go on without a question, and `tunnels` has what `openTunnel` gave.

### Out of this version

- SSH inside PostuiSQL, without the program: a second protocol to keep safe, and no agent, configuration or security key of the user.
- Reading `~/.ssh/config` to suggest servers, an SSH server in a URL or in an option of the command line, sharing the `ControlMaster` of the user, `-R` and `-D`.
- A command to run on the SSH server to reach the database, such as `docker exec`.
- Opening a SQLite file of another machine.
