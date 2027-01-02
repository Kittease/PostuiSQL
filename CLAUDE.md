# PostuiSQL

A PostgreSQL client for the terminal with vim-style keys, written in TypeScript with the `tui` library and compiled to a native binary with scriptc.

Read `docs/spec.md` before any work: it holds the product decisions, layout, default keys, file formats, CLI surface, architecture and native-build rules. `prototype/` is the approved layout (`node prototype/app.ts`), a visual reference only: do not import from it.

When you write or change UI code, load the `tui` skill first.

## Board

Work is tracked in OpenBoard, project `TSQL`, with the `openboard` CLI (`openboard --help` prints its guide).

```sh
openboard show TSQL-12                      # the ticket: context, scope, acceptance criteria
openboard claim TSQL-12 --agent claude      # before you start; keep the claim key it prints
openboard edit TSQL-12 --append-notes "…"   # record decisions and the outcome
openboard move TSQL-12 Review               # when everything below holds
```

## Working on a ticket

You work on exactly one ticket, in the git worktree and branch you were started in. An orchestrator reviews and merges your branch; you never merge, push, or touch another worktree or `main`.

1. Read the ticket and every ticket it depends on that explains an interface you will use.
2. Claim it.
3. Implement the scope. Stay inside it: if something outside is broken or missing, note it on the ticket rather than fixing it, unless your ticket cannot pass without the fix.
4. Prove every acceptance criterion with a test where a test can prove it; otherwise run it and say how you checked.
5. Run `npm run verify` and, when the ticket touches the database, `npm run test:int`. Both must pass.
6. Append to the ticket a section `## Outcome` with: what was built, decisions you took and why, anything you could not do, and how to see it working.
7. Move the ticket to `Review` and stop.

Nobody is available to answer questions. When something is ambiguous, pick the option that best fits `docs/spec.md`, write the decision in the ticket's Outcome, and continue. Stop early only when the ticket cannot be done at all; then set the session to blocked with the reason:

```sh
openboard edit TSQL-12 --agent-session blocked --agent claude --claim <key> --append-notes "Blocked: …"
```

If the orchestrator sends you review feedback, address it with new commits on the same branch and move the ticket back to `Review`. If asked to rebase, rebase onto `main`, resolve conflicts, and re-run the checks.

In `docs/spec.md`, a new section goes at the end, under a `## ` heading of its own. A rebase can stop there on two kinds of conflict:

- **Both sides added a new section at the same place.** Keep both whole, one after the other, with an empty line between them. Never mix their lines.
- **Both sides changed the same line**, such as a row of a table, a list item or a paragraph. Write one that says what both say, and never keep two versions of it. When they disagree, the code of the rebased branch decides: for a key, look at the registered actions.

`test/documents.test.ts` refuses a section that was cut by another one, and a table with the same first cell in two rows. Nothing finds a paragraph or a list item that is there in two versions: read the result.

## Commits

- Atomic: one logical change per commit, each leaving the checks green.
- Format: `<gitmoji> <type>(TSQL-<n>): <subject>`, for example `✨ feat(TSQL-22): add the SQL tokenizer`.
- Conventional types: `feat`, `fix`, `test`, `docs`, `refactor`, `perf`, `build`, `ci`, `chore`. Matching gitmoji: ✨ 🐛 ✅ 📝 ♻️ ⚡ 🏗️ 👷 🔧.
- Subject in the imperative, lower case, no trailing period, 72 characters at most.
- A single subject line. No body, no trailers, no co-author, no AI attribution.

## Definition of done

- Every acceptance criterion of the ticket is met and demonstrated.
- `npm run verify` passes: lint and format (Biome), typecheck, unit and UI tests, native check of every module, native build with Node islands forbidden, smoke run of the binary.
- `npm run guard:tests` passes: no test, snapshot, key or command of `v0.1.0` changed without a reason in `test/guard/approved.json`. Add one with `npm run guard:tests -- --approve "<reason>" "<part of its name>"`, only when the change is right for PostgreSQL users.
- A ticket that changes a file under `src/` other than a test also runs `npm run guard` and writes its table in the Outcome. CI does not run it, and its limits on time are 20 times longer: nothing else sees a smaller slowdown there. It measures with the development server, on a machine of `test/guard/speed.json`.
- A ticket of the module "Other engines" always runs `npm run guard` and writes both results in its Outcome. When a guard is red and the ticket cannot make it green, set the session to blocked: it stops the module ("Other engines" in `docs/spec.md`). Never raise a tolerance, record another reference or approve a loss for PostgreSQL users to get past it.
- Each behaviour has a test: unit tests for pure code, headless UI tests for anything interactive, integration tests against the seed database for anything that sends SQL.
- UI changes are checked at 80x24 and at 160x50.
- Public functions and types have a short doc comment.
- `docs/keys.md` and `docs/cli.md` are not in the diff: they are generated from the actions and the commands with `npm run docs` before a release, which refuses an old one. `docs/config.md` is, when a setting or a theme token changes: run `npm run docs -- docs/config.md`. The drawings of `docs/layout.md` are made by the app: when a test says that they are old, look at what changed, then run `npm run docs -- docs/layout.md`.
- The documents written by hand (`README.md`, `docs/files.md`, `docs/layout.md`, `docs/faq.md`, `docs/terminals.md`, `docs/CONTRIBUTING.md`) stay true: `test/user-docs.test.ts` checks their keys, commands, example files, links and pictures. "Known limits" in the README says what PostuiSQL cannot do: a ticket that lifts one removes it there.
- No new runtime dependency unless the native build passes with it, and the reason is written on the ticket.

## Shared machine

- `POSTUISQL_JOBS=<n>` runs at most `n` test files at the same time. `POSTUISQL_SLOTS=<n>` lets at most `n` compiles run on the whole machine: the others wait in a queue, in `POSTUISQL_SLOTS_DIR`, an absolute path that every worktree must share. Unset, they limit nothing.
- When they are set, keep them for every command, and run tests with `npm test` or `node scripts/test.ts <file>`: `node --test` does not read `POSTUISQL_JOBS`. A command that seems to do nothing can be waiting for its slot: let it wait. Once it has its slot, a compile that does not end in 10 minutes is given up, and says so.
- Start scriptc only through `scripts/build.ts` or `runScriptc` of `scripts/scriptc.ts`, which take the slot. A test that limits the time of a build uses `buildLimit` of `scripts/limits.ts`. One that runs the whole app as a native executable gets it from `nativeApp` of `test/helpers/native-app.ts`, which builds it once for a run.

## Native check

`npm run check:native`, part of `npm run verify`, compiles every module under `src/` with Node islands forbidden, including modules nothing imports yet and functions nothing calls yet. You do not need a throwaway entry point to prove that your module compiles.

| scriptc reports | In `src/` | In a dependency |
| --- | --- | --- |
| Code it cannot compile | fails | fails if one of our modules reaches it |
| A statement that compiles but throws when it runs | fails | fails |
| A warning that the code can behave differently from Node | fails | shown |
| A performance hint (`SC61xx`) | shown | shown |

- Any other kind of warning in `src/` fails too. Fix the code: a `// scriptc-allow` comment does not silence the check.
- Fix a performance hint when the code runs often, for example by replacing `any` with a type.
- An exported generic is checked with `unknown` as its type argument. A method that compiles for real types can be refused there, such as `with` on a `readonly T[]`: use one that also compiles for `unknown`, such as `map`.
- Create the objects of a type as full literals, every property in the same order everywhere: a changed copy is `{ kind: "update", id, relation, key, edits }`, not `{ ...earlier, edits }`. Types with the same property names share one order, even in different modules (SC6014).
- Passing or storing an object as a type with fewer properties copies it (SC6001), such as a `CellEdit` given to a function that takes an `Assignment`. Pass the properties the function needs, or build the narrower object as a literal.
- These two findings can appear in a module that did not change, once the app uses it or another module: the whole program decides whether key order and identity matter. Follow the rules even when the check passes without them.
- Never declare a type as an array of itself, such as `type Json = string | Json[]`: scriptc 0.6.0 follows it without end ([scriptc#5611](https://github.com/vercel-labs/scriptc/issues/5611)). macOS and Linux recover, but on Windows scriptc crashes with status 3221225725 and no message. The check refuses such an alias on every system. Put the array in a class, as `TomlList` does.
- `unknown[]` is no way around it: it compiles without a warning, but a table that is changed and stored back is then merged with the old one.
- The Windows build has no check of the stack depth: recursion that is too deep ends the program instead of throwing a `RangeError`.
- Never hold `posix` or `win32` of `node:path` in a variable: call their functions directly, as `src/config/paths.ts` does. scriptc 0.6.0 forgets a part of its runtime then, and on Windows the program does not link (undefined symbol `scr_sym_new`). Only a build for Windows shows it, and only for a program where nothing else brings that part in.
- Import `test/helpers/whole-runtime.ts` in a program compiled by a test that runs another program (`node:child_process`) or listens to the process (`process.on`). scriptc 0.6.0 leaves out parts of its runtime that others name, and on Windows the program does not link (undefined symbol `scr_rl_open`, `scr_stream_from_dyn_iter` or `scr_warning_new`). The programs of `test/programs/ui/` and `test/programs/config/` have it already, and the app brings those parts in itself.
- Create, open to write and remove files and folders only through `src/config/disk.ts`: the linter refuses the functions of `node:fs` that do it elsewhere in `src/`. On Windows, scriptc 0.6.0 gives `mkdirSync`, `mkdtempSync`, `rmSync`, `rmdirSync`, `unlinkSync`, `chmodSync`, `existsSync`, `openSync` with text flags such as `"wx"`, and `writeFileSync` with a mode a wrong name when the path is not ASCII: `é` becomes `Ã©`. A test program that is compiled must use that module too. `test/programs/config/accents.ts` shows it, on Windows only.
- Start a program only through `src/config/programs.ts`: the linter refuses `spawn`, `spawnSync`, `execFile`, `exec` and `fork` of `node:child_process` elsewhere in `src/`. On Windows, a program given by its name is looked for in the current folder first, and a cloned repository can hold an `ssh.exe`. `findProgram` gives the path of the one in `PATH`. When you need other streams than those of `startTool` and `startListened`, add a function there: scriptc only takes `stdio` as a literal. Two files have an exception, with a `biome-ignore` that says why: that module, and `src/engines/sqlite/owner-process.ts`, whose `fork` starts PostuiSQL again by its full path. `test/program-search.test.ts` shows which program runs, on each system.
- On Windows, `process.kill(pid, 0)` of scriptc 0.6.0 also succeeds for a process that ended, as long as another program has a handle on it. Natively, only the event `exit` of a child tells that it ended: a test program that asks with `process.kill` waits until the process is gone, as `test/programs/tunnels.ts` does.
- To see such an error without Windows, install `zig` and build for it. The program is linked, not run:

  ```sh
  npm install --no-save @scriptc/runtime-win32-x64-msvc@0.6.0   # the version of scriptc
  SCRIPTC_TARGET=x86_64-windows-gnu node scripts/build.ts test/programs/clipboard.ts dist/clipboard.exe
  ```

- `pipe` between two sockets does not wait natively with scriptc 0.6.0: when the second one is full, it still reads the first one and keeps all of it in memory. Where a sender must wait, use `write`, `pause` and `drain`, as `passOn` of `test/helpers/servers.ts` does.
- Give an async generator to an optional method, such as `transaction.copyIn?.(…)`, through a variable typed `AsyncIterable<…>`. With scriptc 0.6.0, the value of the generator's own type compiles and then throws when it runs: "expected AsyncGenerator at $[1], got undefined". Only running the program natively shows it.
- The check loads each module except `src/main.ts` in Node to list its exports, so a module must not start work when it is imported.
- `eval` compiles and then throws when it runs. The linter refuses it, not this check.

## Size of the executable

- `npm run build` compiles for speed what the usage profile of `usage/` has seen run much, and the rest to be small ("The usage profile" in `docs/spec.md`). Do not record it again in a ticket: two recordings cannot be merged. New code works without it, as fast, but weighs more until the next recording.
- Only when what you add must be fast at each key or over many rows, and no scenario of `scripts/usage-scenarios.ts` does it: add the keys there, try them with `npm run record:usage -- --try` after a first `npm run record:usage`, commit `usage/`, and say so on the ticket.
- The executable of the app names its sources from the folder of the project, so its size does not depend on where it is built ("The names of the sources" in `docs/spec.md`). Never use `import.meta` in `src/`, except in a `new URL` given to `fork`: it would bring the path of the build back, which the smoke test refuses.
- What weighs much more than its lines, seen in the symbols of a build without `--strip` (TSQL-243):
  - A generic function is compiled once for each type it is called with. Keep only what needs the type in it, and put the rest in another function, as `busy` of `src/ui/busy.ts` does: its 15 copies weighed 133 kB.
  - Calling an optional method of an interface goes through the dynamic values of scriptc, and brings that method in for every class that has it. Code of one engine calls its own class instead, as `runnerOf` of `src/pg/runner.ts` lets it.
  - `for await` over an interface weighs about 20 kB, and an async generator 15 kB. A loop that awaits `next()` weighs 4 kB.
  - An async function holds much of its body twice: move what does not wait to a plain function.
- Read JSON of unknown content with `jsonObjectOf` of `src/core/json.ts`, never with `value[name]` on a `Record<string, unknown>`: scriptc would add a way to read every member of every class.

## Code rules

- TypeScript must be erasable (no enums, parameter properties, namespaces); Node 24 runs the files directly.
- Stricter compiler options go in `tsconfig.check.json`, used by `npm run typecheck`. `tsconfig.json` is read by scriptc, which applies it to `tui`'s sources too: an option they do not satisfy breaks the native build.
- Prefer checked reads (`??`, `?.`, `=== undefined`) of an array index to `!` or `as`. Out of range, Node gives `undefined`, but the native binary throws `RangeError`. The linter refuses `!`; nothing catches `as`.
- Follow the dependency direction in `docs/spec.md`. UI and CLI code reach the outside world only through `Services` from `src/core`, so they can be tested on fakes.
- A feature registers itself by the names of its files, and edits no shared file: it is what lets several agents work in parallel. `npm run generate` writes the registries, in `src/generated/`, which git ignores. Every npm script that needs them runs it first. Run it yourself after adding, renaming or removing such a file, or after a rebase, when you call `node` directly.

  | File | Exports |
  | --- | --- |
  | `src/ui/panels/<name>.panel.ts` | `<name>Panel`, and `place`: `"sidebar"` or `"main"` |
  | `src/ui/tabs/<name>.tab.ts` | `<name>Tab` |
  | `src/ui/**/<name>.actions.ts` | `<name>Actions`, a function of the app |
  | `src/ui/**/<name>.state.ts` | the type `<Name>State` and `create<Name>State()`, found in `state.<name>`. Each connection has its own, unless the file says `export const shared = true`: only for what is about no connection, such as a file or a layout |
  | `src/ui/**/<name>.feature.ts` | `<name>Feature`: work at start and stop, and at the opening and closing of each connection (`open`, `close`), what is drawn over the panels and takes the keys |
  | `src/ui/**/<name>.commands.ts` | `<name>Commands`, a function of the app: the commands typed after `:` |
  | `src/cli/commands/<name>.commands.ts` | `<name>Commands`, a list |
  | `src/engines/<name>/<name>.engine.ts` | `<name>Engine`, an `Engine`. Found by its id, never by its place in the list |
  | `src/engines/<name>/<name>.driver.ts` | `create<Name>Driver`, a function that gives an `EngineDriver`. Only `src/services.ts` uses it |

  A name such as `row-detail` is `rowDetail` in code. Files are sorted by path. Only when the place on the screen or in the help matters, add `export const order = <number>`: without it, it is 100.
- `src/ui`, `src/cli`, `src/sql`, `src/db` and `src/io` serve every engine: ask the engine what differs, and never name one, read the `code` of an error or write the number of a type. `test/boundary.test.ts` refuses it. What an engine has of its own goes in its folder.
- Do not add a field to `AppState` or a call to `createApp` for one feature: use a state and a feature file.
- A native comparison is a file of its own in `test/programs/ui/` or `test/programs/config/`, which exports `run` and `expected`. Every integration test of `src/pg`, `src/db` and `src/engines/postgresql` also runs natively, unless a line `// Not run natively: <reason>` excludes it.
- The machine is shared: a test that compares a time uses `timeLimit` of `test/helpers/speed.ts`, never a bare number. Windows does not tell its load, and a runner of CI does not see who shares its machine, so their limits are always the long ones, 20 times the number: only a calm developer machine checks the short ones. What a test stops must last longer than that. Wait for the event itself rather than for a number of milliseconds, and give a limit that only catches a hang at least a minute.
- A test that limits memory reads it with `usedMemory` of `test/helpers/memory.ts`, never `rss`, which also counts what Node did not free yet. Check that the test fails when the rows are kept.
- A hook that ends processes uses `endProcess` of `test/helpers/processes.ts`, which accepts one that is already gone: the end of one can end the next between a look and the signal.
- The system decides other things that a test does not control: how many bytes a peer sent before it waited, whether a process that ended is gone, which of two of its events comes first. Never compare them with what one machine showed. Assert the event itself (the peer stopped sending, the process told its exit), or a bound that the test sets, such as the size of the data that it asks for. Accept both orders of the events.
- A command needs an example with its answer in its definition: `npm run test:int` runs those of the guide on the seed. The guide has at most 400 lines.
- Do not write a test or a snapshot that lists every action, panel or command: give the app fixed ones, as `src/ui/help.test.ts` does.
- Key bindings are registered actions with an id and a description. Never read raw keys in a panel.
- Draw with theme tokens. Measure text with `widthOf`, `truncate` and `wrap`, never `string.length`.
- scriptc copies an object when it is passed as another type (warning SC6001), so never rely on `===` between objects: compare scope and name, or ids.
- Values typed by a user reach the server as bound parameters. Identifiers are quoted with the shared helper.
- Never log, print or persist a password.
- Messages shown to the user are plain sentences that say what happened and what to do.

## Development database

```sh
npm run db:up        # Postgres 18 on localhost:54329, database shop
npm run db:reset     # restore the seed
npm run test:int     # each test file gets its own database cloned from the seed template
npm run test:engine -- postgresql   # only the tests of an engine, with the checks that all of them pass
npm run db:up -- mysql              # MySQL 8.4 on localhost:54330; mariadb for MariaDB 11.8 on 54331
```

Several agents share this server. Never write to the `shop` database from a test: use the helper in `test/helpers/db.ts`. Do not stop, remove or reset the container unless your ticket is about it.
