# Layout

PostuiSQL has six panels, and each one has a number in its border. A layout says where they are, how large they are and which ones are hidden. You change it with keys or write it as one line, and PostuiSQL remembers it.

This is the layout you start with. Its line is `1/2/3/4 | 5/6`: panels 1 to 4 one above the other, and beside them 5 above 6.

<!-- screen 120x30: -->
```text
╭─ 1 Profiles ───────────────────╮╭─ 5 SQL · orders ───────────────────────────────────────────────────────────────────╮
│ ● shop-local              repo ││ 1   SELECT * FROM public.orders;                                                   │
│ ○ shop-staging            repo ││                                                                                    │
│ ○ shop-prod            RO user ││                                                                                    │
│                                ││                                                                                    │
│                                ││                                                                                    │
│                                ││                                                                                    │
│                                │╰────────────────────────────────────────────────────────────────────────────────────╯
│                                │╭─ 6  Results  Structure  Chart  Explain  Relations ─────────────────────────────────╮
│                                ││   ◻ id pk  customer_id fk  status      total  currency  items                    … │
│                                ││   ◻  1064            19 →  paid       348.54  EUR       {"qty":4,"sku":"DK-15"}  … │
│                                ││   ◻  1063            13 →  refunded   354.86  USD       {"qty":1,"sku":"CB-07"}  … │
│                                ││   ◻  1062            17 →  refunded   310.49  USD       {"qty":3,"sku":"CB-07"}  … │
│                                ││   ◻  1061            20 →  cancelled  484.51  EUR       {"qty":1,"sku":"KB-01"}  … │
│                                ││   ◻  1060             3 →  refunded   346.25  EUR       {"qty":3,"sku":"ST-03"}  … │
│                                ││   ◻  1059            11 →  cancelled  396.07  USD       {"qty":3,"sku":"CB-07"}  … │
│                                ││   ◻  1058             4 →  paid       400.91  EUR       {"qty":1,"sku":"MS-12"}  … │
│                                ││   ◻  1057            10 →  paid       228.27  USD       {"qty":4,"sku":"KB-01"}  … │
╰────────────────────────────────╯│   ◻  1056             9 →  paid       365.85  EUR       {"qty":4,"sku":"MS-12"}  … │
╭─ 2 Schema ─────────────────────╮│   ◻  1055             8 →  refunded   177.76  EUR       {"qty":2,"sku":"DK-15"}  … │
│ ▾ public                       ││   ◻  1054            22 →  paid        39.63  EUR       {"qty":3,"sku":"KB-01"}  … │
╰────────────────────────────────╯│   ◻  1053            17 →  paid        49.27  EUR       {"qty":1,"sku":"MS-12"}  … │
╭─ 3 Changes ────────────────────╮│   ◻  1052            24 →  pending    384.60  EUR       {"qty":3,"sku":"ST-03"}  … │
│ Nothing queued                 ││   ◻  1051            16 →  paid       496.87  USD       {"qty":4,"sku":"CB-07"}  … │
╰────────────────────────────────╯│   ◻  1050            16 →  shipped    331.04  EUR       {"qty":1,"sku":"HD-40"}  … │
╭─ 4 Queries & reports ──────────╮│   ◻  1049            18 →  refunded   438.11  EUR       {"qty":2,"sku":"DK-15"}  … │
│ ◇ pending-orders               ││   ◻  1048            13 →  refunded   150.84  USD       {"qty":1,"sku":"KB-01"}  … │
╰────────────────────── snippet ─╯╰─────────────────────────────────────────────────── row 1 of 64 · id bigint · 0 ms ─╯
  NORMAL  shop-local › public.orders  postgres@localhost:5432/shop · PostgreSQL 18.1
 i edit · o new · dd delete · Space select · / find · f filter · K whole value · [ ] tabs · Tab next panel · ? help
```

| Number | Panel |
| --- | --- |
| 1 | Profiles |
| 2 | Schema |
| 3 | Changes |
| 4 | Queries & reports |
| 5 | SQL |
| 6 | Results, or the report that is open |

To try what follows without a database, run `postuisql --demo` and type `:layout 5 | 6`. Then type `:layout reset` to go back. The demo saves nothing, so you cannot break anything.

**On this page**

- [The line](#the-line)
- [The keys](#the-keys)
- [The `:layout` command](#the-layout-command)
- [Give names to layouts](#give-names-to-layouts)
- [What is remembered](#what-is-remembered)
- [Go back to the first layout](#go-back-to-the-first-layout)
- [When panels leave, or keys do nothing](#when-panels-leave-or-keys-do-nothing)
- [Mistakes in a line](#mistakes-in-a-line)
- [Recipes](#recipes)

## The line

A line has the numbers of the panels, and says how they are placed:

| Write | To | Example |
| --- | --- | --- |
| `\|` | put things side by side | `5 \| 6` |
| `/` | put things one above the other | `5/6` |
| `( )` | keep things together | `6/(2 \| 5)` |
| `:` and a number | give a size, in columns between `\|` and in rows between `/` | `2:30 \| 5:10/6` |
| `:` and a percentage | give a share of the width or of the height | `5:40% \| 6` |
| `-` | hide a panel, and keep its place | `1/2/-3/4 \| 5/6` |

- `/` groups before `|`. So `2/5 | 6` is 2 above 5 on the left, and 6 on the right.
- Spaces change nothing.
- Each panel is there once at most.
- A panel that you leave out is hidden. It has a place for when you show it: 1 to 4 on the far left, 5 right above 6, and 6 right below 5.

### Examples

`5 | 6` has the query on the left and its results on the right. The other panels are hidden, and the last line says which keys show them.

<!-- screen 120x30: :layout 5 | 6 -->
```text
╭─ 5 SQL · orders ─────────────────────────────────────────╮╭─ 6  Results  Structure  Chart  Explain  Relations ───────╮
│ 1   SELECT * FROM public.orders;                         ││   ◻ id pk  customer_id fk  status      total  currency   │
│                                                          ││   ◻  1064            19 →  paid       348.54  EUR        │
│                                                          ││   ◻  1063            13 →  refunded   354.86  USD        │
│                                                          ││   ◻  1062            17 →  refunded   310.49  USD        │
│                                                          ││   ◻  1061            20 →  cancelled  484.51  EUR        │
│                                                          ││   ◻  1060             3 →  refunded   346.25  EUR        │
│                                                          ││   ◻  1059            11 →  cancelled  396.07  USD        │
│                                                          ││   ◻  1058             4 →  paid       400.91  EUR        │
│                                                          ││   ◻  1057            10 →  paid       228.27  USD        │
│                                                          ││   ◻  1056             9 →  paid       365.85  EUR        │
│                                                          ││   ◻  1055             8 →  refunded   177.76  EUR        │
│                                                          ││   ◻  1054            22 →  paid        39.63  EUR        │
│                                                          ││   ◻  1053            17 →  paid        49.27  EUR        │
│                                                          ││   ◻  1052            24 →  pending    384.60  EUR        │
│                                                          ││   ◻  1051            16 →  paid       496.87  USD        │
│                                                          ││   ◻  1050            16 →  shipped    331.04  EUR        │
│                                                          ││   ◻  1049            18 →  refunded   438.11  EUR        │
│                                                          ││   ◻  1048            13 →  refunded   150.84  USD        │
│                                                          ││   ◻  1047            20 →  refunded   208.34  EUR        │
│                                                          ││   ◻  1046            12 →  shipped    147.81  EUR        │
│                                                          ││   ◻  1045             7 →  cancelled  207.84  EUR        │
│                                                          ││   ◻  1044             4 →  shipped    359.35  EUR        │
│                                                          ││   ◻  1043            10 →  pending    192.14  EUR        │
│                                                          ││   ◻  1042             4 →  paid        44.11  EUR        │
│                                                          ││   ◻  1041             2 →  shipped    286.95  EUR        │
│                                                          ││   ◻  1040             6 →  shipped    464.68  EUR        │
╰──────────────────────────────────────────────────────────╯╰───────────────────────── row 1 of 64 · id bigint · 0 ms ─╯
  NORMAL  shop-local › public.orders  postgres@localhost:5432/shop · PostgreSQL 18.1
 i edit · o new · dd delete · Space select · / find · f filter · K whole value · [ ] tabs · Ctrl+w s sidebar · ? help
```

`2/5 | 6` has the schema above the query, and the results on the right over the whole height.

<!-- screen 120x30: :layout 2/5 | 6 -->
```text
╭─ 2 Schema ───────────────────────────────────────────────╮╭─ 6  Results  Structure  Chart  Explain  Relations ───────╮
│ ▾ public                                                 ││   ◻ id pk  customer_id fk  status      total  currency   │
│   t customers                                      12.4k ││   ◻  1064            19 →  paid       348.54  EUR        │
│   t order_items                                     3.2M ││   ◻  1063            13 →  refunded   354.86  USD        │
│   t orders                                          1.0M ││   ◻  1062            17 →  refunded   310.49  USD        │
│   t products                                           8 ││   ◻  1061            20 →  cancelled  484.51  EUR        │
│   v v_monthly_revenue                                    ││   ◻  1060             3 →  refunded   346.25  EUR        │
│ ▾ audit                                                  ││   ◻  1059            11 →  cancelled  396.07  USD        │
│   t events                                         48.0M ││   ◻  1058             4 →  paid       400.91  EUR        │
│                                                          ││   ◻  1057            10 →  paid       228.27  USD        │
│                                                          ││   ◻  1056             9 →  paid       365.85  EUR        │
│                                                          ││   ◻  1055             8 →  refunded   177.76  EUR        │
│                                                          ││   ◻  1054            22 →  paid        39.63  EUR        │
╰──────────────────────────────────────────────────────────╯│   ◻  1053            17 →  paid        49.27  EUR        │
╭─ 5 SQL · orders ─────────────────────────────────────────╮│   ◻  1052            24 →  pending    384.60  EUR        │
│ 1   SELECT * FROM public.orders;                         ││   ◻  1051            16 →  paid       496.87  USD        │
│                                                          ││   ◻  1050            16 →  shipped    331.04  EUR        │
│                                                          ││   ◻  1049            18 →  refunded   438.11  EUR        │
│                                                          ││   ◻  1048            13 →  refunded   150.84  USD        │
│                                                          ││   ◻  1047            20 →  refunded   208.34  EUR        │
│                                                          ││   ◻  1046            12 →  shipped    147.81  EUR        │
│                                                          ││   ◻  1045             7 →  cancelled  207.84  EUR        │
│                                                          ││   ◻  1044             4 →  shipped    359.35  EUR        │
│                                                          ││   ◻  1043            10 →  pending    192.14  EUR        │
│                                                          ││   ◻  1042             4 →  paid        44.11  EUR        │
│                                                          ││   ◻  1041             2 →  shipped    286.95  EUR        │
│                                                          ││   ◻  1040             6 →  shipped    464.68  EUR        │
╰──────────────────────────────────────────────────────────╯╰───────────────────────── row 1 of 64 · id bigint · 0 ms ─╯
  NORMAL  shop-local › public.orders  postgres@localhost:5432/shop · PostgreSQL 18.1
 i edit · o new · dd delete · Space select · / find · f filter · K whole value · [ ] tabs · g1 g3 g4 show · ? help
```

`6/(1/2/3/4 | 5)` has the results over the whole width, and everything else below. Without the parentheses, 6 would only be above 1.

<!-- screen 120x30: :layout 6/(1/2/3/4 | 5) -->
```text
╭─ 6  Results  Structure  Chart  Explain  Relations ───────────────────────────────────────────────────────────────────╮
│   ◻ id pk  customer_id fk  status      total  currency  items                    shipped_at              created_at  │
│   ◻  1064            19 →  paid       348.54  EUR       {"qty":4,"sku":"DK-15"}  NULL                    2026-12…+00 │
│   ◻  1063            13 →  refunded   354.86  USD       {"qty":1,"sku":"CB-07"}  2026-12-30 09:35:00+00  2026-12…+00 │
│   ◻  1062            17 →  refunded   310.49  USD       {"qty":3,"sku":"CB-07"}  2026-12-29 09:58:00+00  2026-12…+00 │
│   ◻  1061            20 →  cancelled  484.51  EUR       {"qty":1,"sku":"KB-01"}  NULL                    2026-12…+00 │
│   ◻  1060             3 →  refunded   346.25  EUR       {"qty":3,"sku":"ST-03"}  2026-12-28 09:51:00+00  2026-12…+00 │
│   ◻  1059            11 →  cancelled  396.07  USD       {"qty":3,"sku":"CB-07"}  NULL                    2026-12…+00 │
│   ◻  1058             4 →  paid       400.91  EUR       {"qty":1,"sku":"MS-12"}  NULL                    2026-12…+00 │
│   ◻  1057            10 →  paid       228.27  USD       {"qty":4,"sku":"KB-01"}  NULL                    2026-12…+00 │
│   ◻  1056             9 →  paid       365.85  EUR       {"qty":4,"sku":"MS-12"}  NULL                    2026-12…+00 │
│   ◻  1055             8 →  refunded   177.76  EUR       {"qty":2,"sku":"DK-15"}  2026-12-26 09:11:00+00  2026-12…+00 │
│   ◻  1054            22 →  paid        39.63  EUR       {"qty":3,"sku":"KB-01"}  NULL                    2026-12…+00 │
╰───────────────────────────────────────────────────────────────────────────────────── row 1 of 64 · id bigint · 0 ms ─╯
╭─ 1 Profiles ───────────────────╮╭─ 5 SQL · orders ───────────────────────────────────────────────────────────────────╮
│ ● shop-local              repo ││ 1   SELECT * FROM public.orders;                                                   │
│ ○ shop-staging            repo ││                                                                                    │
│ ○ shop-prod            RO user ││                                                                                    │
╰────────────────────────────────╯│                                                                                    │
╭─ 2 Schema ─────────────────────╮│                                                                                    │
│ ▾ public                       ││                                                                                    │
╰────────────────────────────────╯│                                                                                    │
╭─ 3 Changes ────────────────────╮│                                                                                    │
│ Nothing queued                 ││                                                                                    │
╰────────────────────────────────╯│                                                                                    │
╭─ 4 Queries & reports ──────────╮│                                                                                    │
│ ◇ pending-orders               ││                                                                                    │
╰────────────────────── snippet ─╯╰────────────────────────────────────────────────────────────────────────────────────╯
  NORMAL  shop-local › public.orders  postgres@localhost:5432/shop · PostgreSQL 18.1
 i edit · o new · dd delete · Space select · / find · f filter · K whole value · [ ] tabs · Tab next panel · ? help
```

`1/2 | 5/6 | 3/4` has three columns.

<!-- screen 120x30: :layout 1/2 | 5/6 | 3/4 -->
```text
╭─ 1 Profiles ───────────────────╮╭─ 5 SQL · orders ─────────────────────────────────╮╭─ 3 Changes ────────────────────╮
│ ● shop-local              repo ││ 1   SELECT * FROM public.orders;                 ││ Nothing queued                 │
│ ○ shop-staging            repo ││                                                  ││                                │
│ ○ shop-prod            RO user ││                                                  ││                                │
╰────────────────────────────────╯│                                                  ││                                │
╭─ 2 Schema ─────────────────────╮│                                                  ││                                │
│ ▾ public                       ││                                                  ││                                │
│   t customers            12.4k │╰──────────────────────────────────────────────────╯│                                │
│   t order_items           3.2M │╭─ 6  Results  Structure  Chart  Explain … ────────╮│                                │
│   t orders                1.0M ││   ◻ id pk  customer_id fk  status      total  c… ││                                │
│   t products                 8 ││   ◻  1064            19 →  paid       348.54  E… ││                                │
│   v v_monthly_revenue          ││   ◻  1063            13 →  refunded   354.86  U… ││                                │
│ ▾ audit                        ││   ◻  1062            17 →  refunded   310.49  U… ││                                │
│   t events               48.0M ││   ◻  1061            20 →  cancelled  484.51  E… │╰────────────────────────────────╯
│                                ││   ◻  1060             3 →  refunded   346.25  E… │╭─ 4 Queries & reports ──────────╮
│                                ││   ◻  1059            11 →  cancelled  396.07  U… ││ repo  …/shop/.postuisql        │
│                                ││   ◻  1058             4 →  paid       400.91  E… ││ ◇ pending-orders               │
│                                ││   ◻  1057            10 →  paid       228.27  U… ││ ◇ revenue-by-month             │
│                                ││   ◻  1056             9 →  paid       365.85  E… ││ ▦ sales-dashboard              │
│                                ││   ◻  1055             8 →  refunded   177.76  E… ││ user  ~/.postuisql             │
│                                ││   ◻  1054            22 →  paid        39.63  E… ││ ◇ scratch                      │
│                                ││   ◻  1053            17 →  paid        49.27  E… ││                                │
│                                ││   ◻  1052            24 →  pending    384.60  E… ││                                │
│                                ││   ◻  1051            16 →  paid       496.87  U… ││                                │
│                                ││   ◻  1050            16 →  shipped    331.04  E… ││                                │
│                                ││   ◻  1049            18 →  refunded   438.11  E… ││                                │
│                                ││   ◻  1048            13 →  refunded   150.84  U… ││                                │
╰────────────────────────────────╯╰───────────────── row 1 of 64 · id bigint · 0 ms ─╯╰────────────────────── snippet ─╯
  NORMAL  shop-local › public.orders  postgres@localhost:5432/shop · PostgreSQL 18.1
 i edit · o new · dd delete · Space select · / find · f filter · K whole value · [ ] tabs · Tab next panel · ? help
```

`(1/2/3/4):40 | 5:30%/6` is the first layout with two sizes: 40 columns for the left side, and 30 % of the height for the SQL.

<!-- screen 120x30: :layout (1/2/3/4):40 | 5:30%/6 -->
```text
╭─ 1 Profiles ─────────────────────────╮╭─ 5 SQL · orders ─────────────────────────────────────────────────────────────╮
│ ● shop-local                    repo ││ 1   SELECT * FROM public.orders;                                             │
│ ○ shop-staging                  repo ││                                                                              │
│ ○ shop-prod                  RO user ││                                                                              │
│                                      ││                                                                              │
│                                      ││                                                                              │
│                                      ││                                                                              │
│                                      │╰──────────────────────────────────────────────────────────────────────────────╯
│                                      │╭─ 6  Results  Structure  Chart  Explain  Relations ───────────────────────────╮
│                                      ││   ◻ id pk  customer_id fk  status      total  currency  items                │
│                                      ││   ◻  1064            19 →  paid       348.54  EUR       {"qty":4,"sku":"DK-… │
│                                      ││   ◻  1063            13 →  refunded   354.86  USD       {"qty":1,"sku":"CB-… │
│                                      ││   ◻  1062            17 →  refunded   310.49  USD       {"qty":3,"sku":"CB-… │
│                                      ││   ◻  1061            20 →  cancelled  484.51  EUR       {"qty":1,"sku":"KB-… │
│                                      ││   ◻  1060             3 →  refunded   346.25  EUR       {"qty":3,"sku":"ST-… │
│                                      ││   ◻  1059            11 →  cancelled  396.07  USD       {"qty":3,"sku":"CB-… │
│                                      ││   ◻  1058             4 →  paid       400.91  EUR       {"qty":1,"sku":"MS-… │
│                                      ││   ◻  1057            10 →  paid       228.27  USD       {"qty":4,"sku":"KB-… │
╰──────────────────────────────────────╯│   ◻  1056             9 →  paid       365.85  EUR       {"qty":4,"sku":"MS-… │
╭─ 2 Schema ───────────────────────────╮│   ◻  1055             8 →  refunded   177.76  EUR       {"qty":2,"sku":"DK-… │
│ ▾ public                             ││   ◻  1054            22 →  paid        39.63  EUR       {"qty":3,"sku":"KB-… │
╰──────────────────────────────────────╯│   ◻  1053            17 →  paid        49.27  EUR       {"qty":1,"sku":"MS-… │
╭─ 3 Changes ──────────────────────────╮│   ◻  1052            24 →  pending    384.60  EUR       {"qty":3,"sku":"ST-… │
│ Nothing queued                       ││   ◻  1051            16 →  paid       496.87  USD       {"qty":4,"sku":"CB-… │
╰──────────────────────────────────────╯│   ◻  1050            16 →  shipped    331.04  EUR       {"qty":1,"sku":"HD-… │
╭─ 4 Queries & reports ────────────────╮│   ◻  1049            18 →  refunded   438.11  EUR       {"qty":2,"sku":"DK-… │
│ ◇ pending-orders                     ││   ◻  1048            13 →  refunded   150.84  USD       {"qty":1,"sku":"KB-… │
╰──────────────────────────── snippet ─╯╰───────────────────────────────────────────── row 1 of 64 · id bigint · 0 ms ─╯
  NORMAL  shop-local › public.orders  postgres@localhost:5432/shop · PostgreSQL 18.1
 i edit · o new · dd delete · Space select · / find · f filter · K whole value · [ ] tabs · Tab next panel · ? help
```

`1/2/-3/4 | 5/6` is the first layout without panel 3. Its neighbours take its room, and <kbd>g3</kbd> puts it back between 2 and 4.

<!-- screen 120x30: :layout 1/2/-3/4 | 5/6 -->
```text
╭─ 1 Profiles ───────────────────╮╭─ 5 SQL · orders ───────────────────────────────────────────────────────────────────╮
│ ● shop-local              repo ││ 1   SELECT * FROM public.orders;                                                   │
│ ○ shop-staging            repo ││                                                                                    │
│ ○ shop-prod            RO user ││                                                                                    │
╰────────────────────────────────╯│                                                                                    │
╭─ 2 Schema ─────────────────────╮│                                                                                    │
│ ▾ public                       ││                                                                                    │
│   t customers            12.4k │╰────────────────────────────────────────────────────────────────────────────────────╯
│   t order_items           3.2M │╭─ 6  Results  Structure  Chart  Explain  Relations ─────────────────────────────────╮
│   t orders                1.0M ││   ◻ id pk  customer_id fk  status      total  currency  items                    … │
│   t products                 8 ││   ◻  1064            19 →  paid       348.54  EUR       {"qty":4,"sku":"DK-15"}  … │
│   v v_monthly_revenue          ││   ◻  1063            13 →  refunded   354.86  USD       {"qty":1,"sku":"CB-07"}  … │
│ ▾ audit                        ││   ◻  1062            17 →  refunded   310.49  USD       {"qty":3,"sku":"CB-07"}  … │
│   t events               48.0M ││   ◻  1061            20 →  cancelled  484.51  EUR       {"qty":1,"sku":"KB-01"}  … │
│                                ││   ◻  1060             3 →  refunded   346.25  EUR       {"qty":3,"sku":"ST-03"}  … │
│                                ││   ◻  1059            11 →  cancelled  396.07  USD       {"qty":3,"sku":"CB-07"}  … │
│                                ││   ◻  1058             4 →  paid       400.91  EUR       {"qty":1,"sku":"MS-12"}  … │
│                                ││   ◻  1057            10 →  paid       228.27  USD       {"qty":4,"sku":"KB-01"}  … │
│                                ││   ◻  1056             9 →  paid       365.85  EUR       {"qty":4,"sku":"MS-12"}  … │
╰────────────────────────────────╯│   ◻  1055             8 →  refunded   177.76  EUR       {"qty":2,"sku":"DK-15"}  … │
╭─ 4 Queries & reports ──────────╮│   ◻  1054            22 →  paid        39.63  EUR       {"qty":3,"sku":"KB-01"}  … │
│ repo  …/shop/.postuisql        ││   ◻  1053            17 →  paid        49.27  EUR       {"qty":1,"sku":"MS-12"}  … │
│ ◇ pending-orders               ││   ◻  1052            24 →  pending    384.60  EUR       {"qty":3,"sku":"ST-03"}  … │
│ ◇ revenue-by-month             ││   ◻  1051            16 →  paid       496.87  USD       {"qty":4,"sku":"CB-07"}  … │
│ ▦ sales-dashboard              ││   ◻  1050            16 →  shipped    331.04  EUR       {"qty":1,"sku":"HD-40"}  … │
│ user  ~/.postuisql             ││   ◻  1049            18 →  refunded   438.11  EUR       {"qty":2,"sku":"DK-15"}  … │
│ ◇ scratch                      ││   ◻  1048            13 →  refunded   150.84  USD       {"qty":1,"sku":"KB-01"}  … │
╰────────────────────── snippet ─╯╰─────────────────────────────────────────────────── row 1 of 64 · id bigint · 0 ms ─╯
  NORMAL  shop-local › public.orders  postgres@localhost:5432/shop · PostgreSQL 18.1
 i edit · o new · dd delete · Space select · / find · f filter · K whole value · [ ] tabs · g3 show · ? help
```

### Sizes

A size counts the borders of the panel. It belongs to what is right before it: in `1/2:9 | 6`, panel 2 has 9 rows. To give a width to a whole column, group it: `(1/2):40 | 6`.

You rarely need sizes. What has none follows your terminal and what the panels hold:

- Between `|`, a part with only panels 1 to 4 has 26 to 34 columns. The others share the rest equally.
- Between `/`, the SQL is as high as its text, up to two fifths of the height when the results are above or below it. The others share the rest, with more for the schema and for the results.
- Panels 1 to 4 fold when several of them are one above the other in a terminal that is not high enough. The one you used last is open, and the others have one line each. The sizes in that column then wait for a higher terminal.

A size that your terminal has no room for is made smaller on the screen, and comes back when there is room.

## The keys

They are those that vim has for its windows, where vim has one. Press <kbd>Ctrl+w</kbd>, release it, then press the other key. In PostuiSQL, <kbd>?</kbd> then `/layout` lists them.

Below, each small plan is what the panels do on a terminal of 120 columns and 30 rows. The star is the panel you are in, and the last line is the line of the layout.

### Go to a panel

| Keys | What they do |
| --- | --- |
| <kbd>g1</kbd> to <kbd>g6</kbd> | go to the panel with that number, and show it if it is hidden |
| <kbd>Ctrl+h</kbd> <kbd>Ctrl+j</kbd> <kbd>Ctrl+k</kbd> <kbd>Ctrl+l</kbd> | go to the panel on the left, below, above, on the right |
| <kbd>Tab</kbd> <kbd>Shift+Tab</kbd> | go to the next or the previous panel, in the order of the numbers |

<!-- plans 120x30: g5; Ctrl+h; Ctrl+j; g2 -->
```text
before                      Ctrl+h                      Ctrl+j                      g2
┌──────┬────────────────┐   ┌──────┬────────────────┐   ┌──────┬────────────────┐   ┌──────┬────────────────┐
│ 1    │ 5*             │   │ 1*   │ 5              │   │ 1    │ 5              │   │ 1    │ 5              │
│      ├────────────────┤   │      ├────────────────┤   │      ├────────────────┤   ├──────┤                │
│      │ 6              │   │      │ 6              │   │      │ 6*             │   │ 2*   │                │
│      │                │   │      │                │   │      │                │   │      ├────────────────┤
├──────┤                │   ├──────┤                │   ├──────┤                │   │      │ 6              │
│ 2    │                │   │ 2    │                │   │ 2    │                │   │      │                │
├──────┤                │   ├──────┤                │   ├──────┤                │   │      │                │
│ 3    │                │   │ 3    │                │   │ 3    │                │   ├──────┤                │
├──────┤                │   ├──────┤                │   ├──────┤                │   │ 3    │                │
│ 4    │                │   │ 4    │                │   │ 4    │                │   ├──────┤                │
└──────┴────────────────┘   └──────┴────────────────┘   └──────┴────────────────┘   │ 4    │                │
1/2/3/4 | 5/6               1/2/3/4 | 5/6               1/2/3/4 | 5/6               └──────┴────────────────┘
                                                                                    1/2/3/4 | 5/6
```

These keys do not change the layout, except when they show a hidden panel. Here, 2 is only taller because the panels on the left are [folded](#sizes).

### Hide and show

| Keys | What they do |
| --- | --- |
| <kbd>Ctrl+w c</kbd> | hide the panel you are in |
| <kbd>g1</kbd> to <kbd>g6</kbd> | show it again where it was, with the size it had |
| <kbd>Ctrl+w s</kbd>, or `:sidebar` | hide panels 1 to 4, wherever they are. Pressed again, show those that it hid |

PostuiSQL calls panels 1 to 4 the sidebar, also when you have put them elsewhere.

<!-- plans 120x30: g5; Ctrl+w c; Ctrl+w s -->
```text
before                      Ctrl+w c                    Ctrl+w s
┌──────┬────────────────┐   ┌──────┬────────────────┐   ┌───────────────────────┐
│ 1    │ 5*             │   │ 1    │ 6*             │   │ 5*                    │
│      ├────────────────┤   │      │                │   ├───────────────────────┤
│      │ 6              │   │      │                │   │ 6                     │
│      │                │   │      │                │   │                       │
├──────┤                │   ├──────┤                │   │                       │
│ 2    │                │   │ 2    │                │   │                       │
├──────┤                │   ├──────┤                │   └───────────────────────┘
│ 3    │                │   │ 3    │                │   5/6
├──────┤                │   ├──────┤                │
│ 4    │                │   │ 4    │                │
└──────┴────────────────┘   └──────┴────────────────┘
1/2/3/4 | 5/6               1/2/3/4 | 6
```

From `5 | 6`, <kbd>g2</kbd> brings the schema alone, and <kbd>Ctrl+w s</kbd> brings all four:

<!-- plans 120x30: :layout 5 | 6, g6; g2; Ctrl+w s -->
```text
before                      g2                           Ctrl+w s
┌───────────┬───────────┐   ┌──────┬────────┬────────┐   ┌──────┬────────┬────────┐
│ 5         │ 6*        │   │ 2*   │ 5      │ 6      │   │ 1    │ 5      │ 6*     │
│           │           │   │      │        │        │   │      │        │        │
│           │           │   │      │        │        │   │      │        │        │
│           │           │   │      │        │        │   │      │        │        │
│           │           │   │      │        │        │   ├──────┤        │        │
│           │           │   │      │        │        │   │ 2    │        │        │
└───────────┴───────────┘   └──────┴────────┴────────┘   ├──────┤        │        │
5 | 6                       -1/2/-3/-4 | 5 | 6           │ 3    │        │        │
                                                         ├──────┤        │        │
                                                         │ 4    │        │        │
                                                         └──────┴────────┴────────┘
                                                         1/2/3/4 | 5 | 6
```

You do not have to remember which panels are hidden. While some are, the last line has the keys that show them, such as `g5 show` or `Ctrl+w s sidebar`.

### Change the sizes

| Keys | What they do |
| --- | --- |
| <kbd>Ctrl+w +</kbd> <kbd>Ctrl+w -</kbd> | make the panel taller or shorter |
| <kbd>Ctrl+w &gt;</kbd> <kbd>Ctrl+w &lt;</kbd> | make the panel wider or narrower |
| <kbd>Ctrl+w =</kbd> | make every size automatic again, those of `config.toml` too, and move nothing |

A number typed before counts the rows or the columns: `8 Ctrl+w +` adds 8 rows. `Ctrl+w 8 +` is the same.

<!-- plans 120x30: g5; 8 Ctrl+w +; 20 Ctrl+w <; 8 Ctrl+w > -->
```text
before                      8 Ctrl+w +                  20 Ctrl+w <                 8 Ctrl+w >
┌──────┬────────────────┐   ┌──────┬────────────────┐   ┌──────────┬────────────┐   ┌────┬──────────────────┐
│ 1    │ 5*             │   │ 1    │ 5*             │   │ 1        │ 5*         │   │ 1  │ 5*               │
│      ├────────────────┤   │      │                │   │          ├────────────┤   │    ├──────────────────┤
│      │ 6              │   │      │                │   │          │ 6          │   │    │ 6                │
│      │                │   │      ├────────────────┤   │          │            │   │    │                  │
├──────┤                │   │      │ 6              │   ├──────────┤            │   ├────┤                  │
│ 2    │                │   ├──────┤                │   │ 2        │            │   │ 2  │                  │
├──────┤                │   │ 2    │                │   ├──────────┤            │   ├────┤                  │
│ 3    │                │   ├──────┤                │   │ 3        │            │   │ 3  │                  │
├──────┤                │   │ 3    │                │   ├──────────┤            │   ├────┤                  │
│ 4    │                │   ├──────┤                │   │ 4        │            │   │ 4  │                  │
└──────┴────────────────┘   │ 4    │                │   └──────────┴────────────┘   └────┴──────────────────┘
1/2/3/4 | 5/6               └──────┴────────────────┘   (1/2/3/4):54 | 5/6          (1/2/3/4):26 | 5/6
                            1/2/3/4 | 5:16/6
```

Only one border moves: the one on the right of the panel or below it, or the one on its other side when it is the last. It stops when one of its two sides is as small as it can be. That is 26 columns and 3 rows for most panels, 26 columns and 5 rows for the SQL, and 34 columns and 7 rows for the results.

When nothing is above or below the panel, or when it is folded, <kbd>Ctrl+w +</kbd> makes it wider instead, and <kbd>Ctrl+w -</kbd> narrower.

<!-- plans 120x30: :layout (1/2/3/4):60 | 5:16/6, g5; Ctrl+w = -->
```text
before                      Ctrl+w =
┌───────────┬───────────┐   ┌──────┬────────────────┐
│ 1         │ 5*        │   │ 1    │ 5*             │
│           │           │   │      ├────────────────┤
│           │           │   │      │ 6              │
│           ├───────────┤   │      │                │
│           │ 6         │   ├──────┤                │
├───────────┤           │   │ 2    │                │
│ 2         │           │   ├──────┤                │
├───────────┤           │   │ 3    │                │
│ 3         │           │   ├──────┤                │
├───────────┤           │   │ 4    │                │
│ 4         │           │   └──────┴────────────────┘
└───────────┴───────────┘   1/2/3/4 | 5/6
(1/2/3/4):60 | 5:16/6
```

### Move a panel to a side

| Keys | Where the panel goes |
| --- | --- |
| <kbd>Ctrl+w H</kbd> | to the far left, over the whole height |
| <kbd>Ctrl+w J</kbd> | to the bottom, over the whole width |
| <kbd>Ctrl+w K</kbd> | to the top, over the whole width |
| <kbd>Ctrl+w L</kbd> | to the far right, over the whole height |

<!-- plans 120x30: g5; Ctrl+w H; Ctrl+w J -->
```text
before                      Ctrl+w H                     Ctrl+w J
┌──────┬────────────────┐   ┌────────┬──────┬────────┐   ┌──────┬────────────────┐
│ 1    │ 5*             │   │ 5*     │ 1    │ 6      │   │ 1    │ 6              │
│      ├────────────────┤   │        │      │        │   │      │                │
│      │ 6              │   │        │      │        │   ├──────┤                │
│      │                │   │        │      │        │   │ 2    │                │
├──────┤                │   │        ├──────┤        │   ├──────┤                │
│ 2    │                │   │        │ 2    │        │   │ 3    │                │
├──────┤                │   │        ├──────┤        │   ├──────┤                │
│ 3    │                │   │        │ 3    │        │   │ 4    │                │
├──────┤                │   │        ├──────┤        │   ├──────┴────────────────┤
│ 4    │                │   │        │ 4    │        │   │ 5*                    │
└──────┴────────────────┘   └────────┴──────┴────────┘   └───────────────────────┘
1/2/3/4 | 5/6               5 | 1/2/3/4 | 6              (1/2/3/4 | 6)/5
```

<!-- plans 120x30: g5; Ctrl+w K; Ctrl+w L -->
```text
before                      Ctrl+w K                    Ctrl+w L
┌──────┬────────────────┐   ┌───────────────────────┐   ┌──────┬────────┬────────┐
│ 1    │ 5*             │   │ 5*                    │   │ 1    │ 6      │ 5*     │
│      ├────────────────┤   ├──────┬────────────────┤   │      │        │        │
│      │ 6              │   │ 1    │ 6              │   │      │        │        │
│      │                │   │      │                │   │      │        │        │
├──────┤                │   ├──────┤                │   ├──────┤        │        │
│ 2    │                │   │ 2    │                │   │ 2    │        │        │
├──────┤                │   ├──────┤                │   ├──────┤        │        │
│ 3    │                │   │ 3    │                │   │ 3    │        │        │
├──────┤                │   ├──────┤                │   ├──────┤        │        │
│ 4    │                │   │ 4    │                │   │ 4    │        │        │
└──────┴────────────────┘   └──────┴────────────────┘   └──────┴────────┴────────┘
1/2/3/4 | 5/6               5/(1/2/3/4 | 6)             1/2/3/4 | 6 | 5
```

You stay in the panel that moves, so you can go on with it.

### Move a panel next to another one

Type the number of the other panel between the two keys. The panel goes on that side of it, and shares its room:

<!-- plans 120x30: g5; Ctrl+w 2 H; Ctrl+w 2 J -->
```text
before                      Ctrl+w 2 H                  Ctrl+w 2 J
┌──────┬────────────────┐   ┌───────────┬───────────┐   ┌───────────┬───────────┐
│ 1    │ 5*             │   │ 1         │ 6         │   │ 1         │ 6         │
│      ├────────────────┤   │           │           │   ├───────────┤           │
│      │ 6              │   ├──────┬────┤           │   │ 2         │           │
│      │                │   │ 5*   │ 2  │           │   ├───────────┤           │
├──────┤                │   │      │    │           │   │ 5*        │           │
│ 2    │                │   ├──────┴────┤           │   │           │           │
├──────┤                │   │ 3         │           │   ├───────────┤           │
│ 3    │                │   ├───────────┤           │   │ 3         │           │
├──────┤                │   │ 4         │           │   ├───────────┤           │
│ 4    │                │   └───────────┴───────────┘   │ 4         │           │
└──────┴────────────────┘   1/(5 | 2)/3/4 | 6           └───────────┴───────────┘
1/2/3/4 | 5/6                                           1/2/5/3/4 | 6
```

<!-- plans 120x30: g5; Ctrl+w 2 K; Ctrl+w 2 L -->
```text
before                      Ctrl+w 2 K                  Ctrl+w 2 L
┌──────┬────────────────┐   ┌───────────┬───────────┐   ┌───────────┬───────────┐
│ 1    │ 5*             │   │ 1         │ 6         │   │ 1         │ 6         │
│      ├────────────────┤   ├───────────┤           │   │           │           │
│      │ 6              │   │ 5*        │           │   ├────┬──────┤           │
│      │                │   │           │           │   │ 2  │ 5*   │           │
├──────┤                │   ├───────────┤           │   │    │      │           │
│ 2    │                │   │ 2         │           │   ├────┴──────┤           │
├──────┤                │   ├───────────┤           │   │ 3         │           │
│ 3    │                │   │ 3         │           │   ├───────────┤           │
├──────┤                │   ├───────────┤           │   │ 4         │           │
│ 4    │                │   │ 4         │           │   └───────────┴───────────┘
└──────┴────────────────┘   └───────────┴───────────┘   1/(2 | 5)/3/4 | 6
1/2/3/4 | 5/6               1/5/2/3/4 | 6
```

### Exchange and rotate

| Keys | What they do |
| --- | --- |
| <kbd>Ctrl+w x</kbd> | exchange the panel with the next one of its row or column, or with the one before when it is the last |
| `Ctrl+w 2 x` | exchange it with panel 2, wherever that one is. Pressed again, it takes the exchange back |
| <kbd>Ctrl+w r</kbd> | move each part of its row or column one place further, and the last one to the start |
| <kbd>Ctrl+w R</kbd> | the same, backwards |

<!-- plans 120x30: g5; Ctrl+w x; Ctrl+w 2 x -->
```text
before                      Ctrl+w x                    Ctrl+w 2 x
┌──────┬────────────────┐   ┌──────┬────────────────┐   ┌───────────┬───────────┐
│ 1    │ 5*             │   │ 1    │ 6              │   │ 1         │ 2         │
│      ├────────────────┤   │      │                │   │           │           │
│      │ 6              │   │      │                │   ├───────────┤           │
│      │                │   │      │                │   │ 5*        │           │
├──────┤                │   ├──────┤                │   │           ├───────────┤
│ 2    │                │   │ 2    │                │   │           │ 6         │
├──────┤                │   │      ├────────────────┤   ├───────────┤           │
│ 3    │                │   │      │ 5*             │   │ 3         │           │
├──────┤                │   ├──────┤                │   ├───────────┤           │
│ 4    │                │   │ 3    │                │   │ 4         │           │
└──────┴────────────────┘   ├──────┤                │   └───────────┴───────────┘
1/2/3/4 | 5/6               │ 4    │                │   1/5/3/4 | 2/6
                            └──────┴────────────────┘
                            1/2/3/4 | 6/5
```

<!-- plans 120x30: :layout 1/2/3/4 | 5 | 6, g6; Ctrl+w x; Ctrl+w r; Ctrl+w R -->
```text
before                       Ctrl+w x                     Ctrl+w r                     Ctrl+w R
┌──────┬────────┬────────┐   ┌──────┬────────┬────────┐   ┌────────┬──────┬────────┐   ┌────────┬────────┬──────┐
│ 1    │ 5      │ 6*     │   │ 1    │ 6*     │ 5      │   │ 6*     │ 1    │ 5      │   │ 5      │ 6*     │ 1    │
│      │        │        │   │      │        │        │   │        │      │        │   │        │        │      │
│      │        │        │   │      │        │        │   │        │      │        │   │        │        │      │
│      │        │        │   │      │        │        │   │        │      │        │   │        │        │      │
├──────┤        │        │   ├──────┤        │        │   │        ├──────┤        │   │        │        ├──────┤
│ 2    │        │        │   │ 2    │        │        │   │        │ 2    │        │   │        │        │ 2    │
├──────┤        │        │   ├──────┤        │        │   │        ├──────┤        │   │        │        ├──────┤
│ 3    │        │        │   │ 3    │        │        │   │        │ 3    │        │   │        │        │ 3    │
├──────┤        │        │   ├──────┤        │        │   │        ├──────┤        │   │        │        ├──────┤
│ 4    │        │        │   │ 4    │        │        │   │        │ 4    │        │   │        │        │ 4    │
└──────┴────────┴────────┘   └──────┴────────┴────────┘   └────────┴──────┴────────┘   └────────┴────────┴──────┘
1/2/3/4 | 5 | 6              1/2/3/4 | 6 | 5              6 | 1/2/3/4 | 5              5 | 6 | 1/2/3/4
```

A number before <kbd>Ctrl+w r</kbd> or <kbd>Ctrl+w R</kbd> is a number of times, not a panel. These keys go over the hidden panels, which keep their place. A panel keeps its size when it moves in its own row or column, and gets an automatic one elsewhere.

### Go through your layouts

| Keys | What they do |
| --- | --- |
| <kbd>Ctrl+w Space</kbd> | go to the next layout that has a [name](#give-names-to-layouts), and from the last one to `default` |

<!-- plans 120x30: ; Ctrl+w Space; 2 Ctrl+w Space -->
```text
before                      Ctrl+w Space                2 Ctrl+w Space
┌──────┬────────────────┐   ┌───────────┬───────────┐   ┌───────────┬───────────┐
│ 1    │ 5              │   │ 5         │ 6*        │   │ 2         │ 6*        │
│      ├────────────────┤   │           │           │   │           │           │
│      │ 6*             │   │           │           │   │           │           │
│      │                │   │           │           │   ├───────────┤           │
├──────┤                │   │           │           │   │ 5         │           │
│ 2    │                │   │           │           │   │           │           │
├──────┤                │   └───────────┴───────────┘   │           │           │
│ 3    │                │   5 | 6                       └───────────┴───────────┘
├──────┤                │                               2/5 | 6
│ 4    │                │
└──────┴────────────────┘
1/2/3/4 | 5/6
```

### Zoom

<kbd>+</kbd> alone, without <kbd>Ctrl+w</kbd>, shows the panel you are in on the whole screen, and puts the others back when you press it again. The layout does not change.

## The `:layout` command

| What you type | What it does |
| --- | --- |
| `:layout` | shows the name and the line of the layout you have |
| `:layout 2/5 \| 6` | uses this line |
| `:layout focus` | goes to the layout that has this [name](#give-names-to-layouts) |
| `:layout reset` | forgets what you changed, and goes back to the layout as its name says |

`:layout` alone answers at the bottom of the screen. The line of the layout is between quotes, ready to paste in `config.toml`:

<!-- messages 120x30: :layout 2/5 | 6; :layout; :layout reset; :layout focus; :layout large -->
```text
:layout
  Layout default, changed: "2/5 | 6"
:layout reset
  Layout default. :layout 2/5 | 6 brings back the one you had.
:layout focus
  Layout focus. :layout 2/5 | 6 brings back the one you had.
:layout large
  There is no layout "large". Choose one of: default, focus, review. Or write one, such as 5 | 6.
```

Going to a name or to `reset` forgets what you changed, so the message has the line that brings it back. It leaves after a few seconds, or once you have that layout again. <kbd>g&lt;</kbd> shows the last messages again.

## Give names to layouts

Write them in the `[layout]` section of `config.toml`:

```toml
# .postuisql/config.toml
[layout]
default = "1/2/3/4 | 5/6"
focus = "5 | 6"
review = "2/5 | 6"
```

Then `:layout review` goes to one, and <kbd>Ctrl+w Space</kbd> goes to the next. PostuiSQL reads the file when it opens.

- `default` is the layout that you start with. Leave it out to keep the one of the example.
- The other names are yours to choose. A name starts with a letter, then has letters, digits, `-` and `_`. `reset` cannot be one.

To write a layout without thinking of its line, place the panels with the keys, type `:layout`, and copy the line that it shows. To select it with the mouse, [hold Shift, or Option](faq.md#the-mouse-no-longer-selects-text-in-my-terminal).

### For you, or for your team

There can be two such files:

| File | Who has these layouts |
| --- | --- |
| `~/.postuisql/config.toml` | you, everywhere |
| `.postuisql/config.toml` in a repository | everyone who works on the repository, once you commit it |

You have the names of both. When both have the same name, `default` included, **the one of the repository wins**.

A line with a mistake is left out, and the other layouts still work. If the repository has the mistake, your layout of the same name is used. PostuiSQL says so when it opens, and prints the file, the line and the character in your terminal, where you can read them once you quit.

## What is remembered

When you quit, PostuiSQL writes your layout in `~/.postuisql/state/panels.json`, and it is there again the next time, whatever the database is:

```json
{ "name": "review", "layout": "(2/5):70 | 6", "sidebar": [1] }
```

- `"name"` is the last layout you went to by its name. It is not there for `default`.
- `"layout"` is the line of what you have, sizes and hidden panels included. It is only there when you changed something since. **It wins over `config.toml`.**
- `"sidebar"` has the panels that <kbd>Ctrl+w s</kbd> hides now, and will show again.

So when you edit a layout in `config.toml` and see no difference, you have changes of your own over it: type `:layout reset`.

You never have to write this file. It is only yours, and is not in the repository.

## Go back to the first layout

Type `:layout reset`. It forgets the changes of the layout you are on, and `:layout default` goes to the first one.

- When `config.toml` has another `default`, `:layout 1/2/3/4 | 5/6` gives the one of this page.
- If you only want the sizes back, <kbd>Ctrl+w =</kbd> moves nothing.
- If you only miss the panels on the left, <kbd>Ctrl+w s</kbd> shows them.
- To forget everything without opening PostuiSQL, delete `~/.postuisql/state/panels.json`.

## When panels leave, or keys do nothing

### The terminal is too small

Some layouts need more room than your terminal has. The panels that you used the longest ago then leave the screen. In 80 columns, `1/2/3/4 | 5 | 6` has room for two of its three columns:

<!-- screen 80x24: :layout 1/2/3/4 | 5 | 6 -->
```text
╭─ 1 Profiles ───────────╮╭─ 6  Results  Structure  Chart  Explain  Relations ─╮
│ ● shop-local      repo ││   ◻ id pk  customer_id fk  status      total  cur… │
│ ○ shop-staging    repo ││   ◻  1064            19 →  paid       348.54  EUR  │
│ ○ shop-prod    RO user ││   ◻  1063            13 →  refunded   354.86  USD  │
│                        ││   ◻  1062            17 →  refunded   310.49  USD  │
│                        ││   ◻  1061            20 →  cancelled  484.51  EUR  │
│                        ││   ◻  1060             3 →  refunded   346.25  EUR  │
│                        ││   ◻  1059            11 →  cancelled  396.07  USD  │
│                        ││   ◻  1058             4 →  paid       400.91  EUR  │
│                        ││   ◻  1057            10 →  paid       228.27  USD  │
│                        ││   ◻  1056             9 →  paid       365.85  EUR  │
│                        ││   ◻  1055             8 →  refunded   177.76  EUR  │
╰────────────────────────╯│   ◻  1054            22 →  paid        39.63  EUR  │
╭─ 2 Schema ─────────────╮│   ◻  1053            17 →  paid        49.27  EUR  │
│ ▾ public               ││   ◻  1052            24 →  pending    384.60  EUR  │
╰────────────────────────╯│   ◻  1051            16 →  paid       496.87  USD  │
╭─ 3 Changes ────────────╮│   ◻  1050            16 →  shipped    331.04  EUR  │
│ Nothing queued         ││   ◻  1049            18 →  refunded   438.11  EUR  │
╰────────────────────────╯│   ◻  1048            13 →  refunded   150.84  USD  │
╭─ 4 Queries & reports ──╮│   ◻  1047            20 →  refunded   208.34  EUR  │
│ ◇ pending-orders       ││   ◻  1046            12 →  shipped    147.81  EUR  │
╰────────────── snippet ─╯╰─────────────────── row 1 of 64 · id bigint · 0 ms ─╯
  NORMAL  shop-local › public.orders  postgres@localhost:5432/shop
 i edit · o new · dd delete · Space select · / find · f filter · ? help
```

Nothing is lost: the layout is the same, and they come back when the terminal is larger. Until then, go to a panel to see it, and another one leaves. Here from 6, <kbd>g5</kbd> takes the panels on the left away, then <kbd>g2</kbd> brings them back:

<!-- plans 80x24: :layout 1/2/3/4 | 5 | 6, g6; g5; g2 -->
```text
before              g5                  g2
┌────┬──────────┐   ┌───────┬───────┐   ┌────┬──────────┐
│ 1  │ 6*       │   │ 5*    │ 6     │   │ 1  │ 6        │
│    │          │   │       │       │   ├────┤          │
├────┤          │   │       │       │   │ 2* │          │
│ 2  │          │   │       │       │   │    │          │
├────┤          │   │       │       │   ├────┤          │
│ 3  │          │   └───────┴───────┘   │ 3  │          │
├────┤          │   1/2/3/4 | 5 | 6     ├────┤          │
│ 4  │          │                       │ 4  │          │
└────┴──────────┘                       └────┴──────────┘
1/2/3/4 | 5 | 6                         1/2/3/4 | 5 | 6
```

A message says so the first time: `No room for every panel: g1 to g6 show the others.` It leaves when every panel has room again. This never happens with the first layout.

### The results are hidden

When you run or explain a statement while panel 6 is hidden, PostuiSQL shows it, since you would see nothing otherwise. You stay in the SQL.

<!-- plans 120x30: :layout 1/2/3/4 | 5/-6, g5; Enter -->
```text
before                      Enter
┌──────┬────────────────┐   ┌──────┬────────────────┐
│ 1    │ 5*             │   │ 1    │ 5*             │
│      │                │   │      ├────────────────┤
│      │                │   │      │ 6              │
│      │                │   │      │                │
├──────┤                │   ├──────┤                │
│ 2    │                │   │ 2    │                │
├──────┤                │   ├──────┤                │
│ 3    │                │   │ 3    │                │
├──────┤                │   ├──────┤                │
│ 4    │                │   │ 4    │                │
└──────┴────────────────┘   └──────┴────────────────┘
1/2/3/4 | 5                 1/2/3/4 | 5/6
```

### A report is open

A report takes the place of 6, and hides 5 until you close it with <kbd>Esc</kbd>. The keys move it and resize it as they do for the results. Here from `5 | 6`:

<!-- plans 120x30: :layout 5 | 6, g6; :report sales-dashboard -->
```text
before                      :report sales-dashboard
┌───────────┬───────────┐   ┌───────────────────────┐
│ 5         │ 6*        │   │ 6*                    │
│           │           │   │                       │
│           │           │   │                       │
│           │           │   │                       │
│           │           │   │                       │
│           │           │   │                       │
└───────────┴───────────┘   └───────────────────────┘
5 | 6                       5 | 6
```

A layout that only shows 5 cannot be used meanwhile.

### Why a key does nothing

A message says why, at the bottom of the screen. It leaves after a few seconds, or as soon as it is no longer true: `Panel 3 is hidden. g3 shows it again.` leaves when you press <kbd>g3</kbd>. <kbd>g&lt;</kbd> shows the last messages again.

This is what you can read with the first layout, in the SQL panel:

<!-- messages 120x30: g5; Ctrl+w 5 x; Ctrl+w 7 x -->
```text
Ctrl+w 5 x
  Panel 5 is this one. Type the number of another panel.
Ctrl+w 7 x
  There is no panel 7. Each panel has its number, 1 to 6, in its border.
```

When panel 3 is hidden:

<!-- messages 120x30: :layout 1/2/-3/4 | 5/6, g5; Ctrl+w 3 x -->
```text
Ctrl+w 3 x
  Panel 3 is hidden. g3 shows it again.
```

When the panel is the only one:

<!-- messages 120x30: :layout 5, g5; Ctrl+w c; Ctrl+w H; Ctrl+w > -->
```text
Ctrl+w c
  This is the only panel shown, so it stays. Show another one to hide it.
Ctrl+w H
  This is the only panel shown, so it cannot move. Show another one to move it.
Ctrl+w >
  The sidebar is hidden, so no width can change. Ctrl+w s shows it again.
```

When only panels 1 to 4 are shown:

<!-- messages 120x30: :layout 1/2, g1; Ctrl+w s; Ctrl+w > -->
```text
Ctrl+w s
  Only the sidebar is shown. Show SQL with g5 or Results with g6 to hide it.
Ctrl+w >
  No panel is on the left or the right of this one, so its width cannot change.
```

When a report is open:

<!-- messages 120x30: :report sales-dashboard; Ctrl+w 5 J; :layout 5 -->
```text
Ctrl+w 5 J
  The report hides panel 5. Close it to move a panel there.
:layout 5
  This layout only shows SQL, which the report hides. Close the report to use it.
```

When a panel is zoomed with <kbd>+</kbd>:

<!-- messages 120x30: g5, +; Ctrl+w +; Ctrl+w =; Ctrl+w c; Ctrl+w H; Ctrl+w s; Ctrl+w Space -->
```text
Ctrl+w +
  A zoomed panel has all the room. Leave the zoom to resize it.
Ctrl+w =
  A zoomed panel has all the room. Leave the zoom to resize it.
Ctrl+w c
  A zoomed panel has all the room. Leave the zoom to hide it.
Ctrl+w H
  A zoomed panel has all the room. Leave the zoom to move it.
Ctrl+w s
  A zoomed panel has all the room. Leave the zoom to hide or show the sidebar.
Ctrl+w Space
  A zoomed panel has all the room. Leave the zoom to change the layout.
```

## Mistakes in a line

A line with a mistake changes nothing. The message says at which character the mistake is, counted from 1:

| What you wrote | What PostuiSQL says | A right line |
| --- | --- | --- |
| `5 \| 7` | There is no panel 7, at character 5. The panels are 1 to 6. | `5 \| 6` |
| `5 \| 6/5` | Panel 5 is written twice, at characters 1 and 7. Keep only one. | `5 \| 6` |
| `5 6` | Nothing says where the part at character 3 goes. Write \| before it to put it beside the one before, or / to put it below. | `5 \| 6` |
| `5 \|` | A panel is missing at character 4. Write its number, or a group in parentheses. | `5 \| 6` |
| `sql \| 6` | "s" at character 1 means nothing in a layout. Write numbers of panels with \| / ( ) - : and % only. | `5 \| 6` |
| `6/(1/2 \| 5` | The parenthesis opened at character 3 is never closed. Add ) at the end of its group. | `6/(1/2 \| 5)` |
| `1/2) \| 5` | The parenthesis closed at character 4 was never opened. Remove it, or add ( before its group. | `(1/2):30 \| 5` |
| `-(1/2) \| 5` | The - at character 1 must be followed by the number of a panel. To hide several panels, write - before each one. | `-1/-2 \| 5` |
| `-5 \| -6` | Every panel of the layout is hidden. Remove the - before at least one of them. | `-5 \| 6` |
| `5: \| 6` | A size is missing after the : at character 2. Write a number of columns or rows, or a percentage such as 30%. | `5:40 \| 6` |
| `5:0 \| 6` | The size at character 3 must be from 1 to 9999 columns or rows, or from 1% to 100%. | `5:40 \| 6` |
| `(5:30):20 \| 6` | The size at character 8 is the second one of the same part. Keep only one. | `5:30 \| 6` |
| `2 \| (5 \| 6):40` | The size at character 13 is that of a row inside a row, which are one row. Give a size to its parts instead. | `2 \| 5:40 \| 6` |
| `(5 \| 6):40` | The size at character 9 is that of the whole layout, which always fills the screen. Remove it. | `5:40 \| 6` |
| `((((((((((( 5 ))))))))))) \| 6` | Too many parentheses are inside one another at character 11. Remove those that are not needed. | `5 \| 6` |
| `""` | The layout is empty. Write the number of at least one panel, such as 5 \| 6. | `5 \| 6` |

A number or a word that is no layout has another answer: `:layout large` lists the names that exist.

## Recipes

Type `:layout` and the line, or give it a name in `config.toml`.

### Only the query and its results

`5 | 6` puts them side by side, and `5/6` one above the other. With the keys, from the first layout: <kbd>g6</kbd>, <kbd>Ctrl+w L</kbd>, then <kbd>Ctrl+w s</kbd>.

<!-- plans 120x30: ; :layout 5 | 6; :layout 5/6 -->
```text
before                      :layout 5 | 6               :layout 5/6
┌──────┬────────────────┐   ┌───────────┬───────────┐   ┌───────────────────────┐
│ 1    │ 5              │   │ 5         │ 6*        │   │ 5                     │
│      ├────────────────┤   │           │           │   ├───────────────────────┤
│      │ 6*             │   │           │           │   │ 6*                    │
│      │                │   │           │           │   │                       │
├──────┤                │   │           │           │   │                       │
│ 2    │                │   │           │           │   │                       │
├──────┤                │   └───────────┴───────────┘   └───────────────────────┘
│ 3    │                │   5 | 6                       5/6
├──────┤                │
│ 4    │                │
└──────┴────────────────┘
1/2/3/4 | 5/6
```

### The schema beside the results

`5/(2 | 6)` has the query at the top, and below it the tables beside their rows.

<!-- screen 120x30: :layout 5/(2 | 6) -->
```text
╭─ 5 SQL · orders ─────────────────────────────────────────────────────────────────────────────────────────────────────╮
│ 1   SELECT * FROM public.orders;                                                                                     │
│                                                                                                                      │
│                                                                                                                      │
│                                                                                                                      │
│                                                                                                                      │
│                                                                                                                      │
╰──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╯
╭─ 2 Schema ─────────────────────╮╭─ 6  Results  Structure  Chart  Explain  Relations ─────────────────────────────────╮
│ ▾ public                       ││   ◻ id pk  customer_id fk  status      total  currency  items                    … │
│   t customers            12.4k ││   ◻  1064            19 →  paid       348.54  EUR       {"qty":4,"sku":"DK-15"}  … │
│   t order_items           3.2M ││   ◻  1063            13 →  refunded   354.86  USD       {"qty":1,"sku":"CB-07"}  … │
│   t orders                1.0M ││   ◻  1062            17 →  refunded   310.49  USD       {"qty":3,"sku":"CB-07"}  … │
│   t products                 8 ││   ◻  1061            20 →  cancelled  484.51  EUR       {"qty":1,"sku":"KB-01"}  … │
│   v v_monthly_revenue          ││   ◻  1060             3 →  refunded   346.25  EUR       {"qty":3,"sku":"ST-03"}  … │
│ ▾ audit                        ││   ◻  1059            11 →  cancelled  396.07  USD       {"qty":3,"sku":"CB-07"}  … │
│   t events               48.0M ││   ◻  1058             4 →  paid       400.91  EUR       {"qty":1,"sku":"MS-12"}  … │
│                                ││   ◻  1057            10 →  paid       228.27  USD       {"qty":4,"sku":"KB-01"}  … │
│                                ││   ◻  1056             9 →  paid       365.85  EUR       {"qty":4,"sku":"MS-12"}  … │
│                                ││   ◻  1055             8 →  refunded   177.76  EUR       {"qty":2,"sku":"DK-15"}  … │
│                                ││   ◻  1054            22 →  paid        39.63  EUR       {"qty":3,"sku":"KB-01"}  … │
│                                ││   ◻  1053            17 →  paid        49.27  EUR       {"qty":1,"sku":"MS-12"}  … │
│                                ││   ◻  1052            24 →  pending    384.60  EUR       {"qty":3,"sku":"ST-03"}  … │
│                                ││   ◻  1051            16 →  paid       496.87  USD       {"qty":4,"sku":"CB-07"}  … │
│                                ││   ◻  1050            16 →  shipped    331.04  EUR       {"qty":1,"sku":"HD-40"}  … │
│                                ││   ◻  1049            18 →  refunded   438.11  EUR       {"qty":2,"sku":"DK-15"}  … │
│                                ││   ◻  1048            13 →  refunded   150.84  USD       {"qty":1,"sku":"KB-01"}  … │
╰────────────────────────────────╯╰─────────────────────────────────────────────────── row 1 of 64 · id bigint · 0 ms ─╯
  NORMAL  shop-local › public.orders  postgres@localhost:5432/shop · PostgreSQL 18.1
 i edit · o new · dd delete · Space select · / find · f filter · K whole value · [ ] tabs · g1 g3 g4 show · ? help
```

### The results over the whole width

`(2 | 5)/6` is for tables with many columns. `6/(1/2/3/4 | 5)` is another way, which keeps every panel.

<!-- screen 120x30: :layout (2 | 5)/6 -->
```text
╭─ 2 Schema ─────────────────────╮╭─ 5 SQL · orders ───────────────────────────────────────────────────────────────────╮
│ ▾ public                       ││ 1   SELECT * FROM public.orders;                                                   │
│   t customers            12.4k ││                                                                                    │
│   t order_items           3.2M ││                                                                                    │
│   t orders                1.0M ││                                                                                    │
│   t products                 8 ││                                                                                    │
│   v v_monthly_revenue          ││                                                                                    │
│ ▾ audit                        ││                                                                                    │
│   t events               48.0M ││                                                                                    │
│                                ││                                                                                    │
│                                ││                                                                                    │
│                                ││                                                                                    │
│                                ││                                                                                    │
╰────────────────────────────────╯╰────────────────────────────────────────────────────────────────────────────────────╯
╭─ 6  Results  Structure  Chart  Explain  Relations ───────────────────────────────────────────────────────────────────╮
│   ◻ id pk  customer_id fk  status      total  currency  items                    shipped_at              created_at  │
│   ◻  1064            19 →  paid       348.54  EUR       {"qty":4,"sku":"DK-15"}  NULL                    2026-12…+00 │
│   ◻  1063            13 →  refunded   354.86  USD       {"qty":1,"sku":"CB-07"}  2026-12-30 09:35:00+00  2026-12…+00 │
│   ◻  1062            17 →  refunded   310.49  USD       {"qty":3,"sku":"CB-07"}  2026-12-29 09:58:00+00  2026-12…+00 │
│   ◻  1061            20 →  cancelled  484.51  EUR       {"qty":1,"sku":"KB-01"}  NULL                    2026-12…+00 │
│   ◻  1060             3 →  refunded   346.25  EUR       {"qty":3,"sku":"ST-03"}  2026-12-28 09:51:00+00  2026-12…+00 │
│   ◻  1059            11 →  cancelled  396.07  USD       {"qty":3,"sku":"CB-07"}  NULL                    2026-12…+00 │
│   ◻  1058             4 →  paid       400.91  EUR       {"qty":1,"sku":"MS-12"}  NULL                    2026-12…+00 │
│   ◻  1057            10 →  paid       228.27  USD       {"qty":4,"sku":"KB-01"}  NULL                    2026-12…+00 │
│   ◻  1056             9 →  paid       365.85  EUR       {"qty":4,"sku":"MS-12"}  NULL                    2026-12…+00 │
│   ◻  1055             8 →  refunded   177.76  EUR       {"qty":2,"sku":"DK-15"}  2026-12-26 09:11:00+00  2026-12…+00 │
│   ◻  1054            22 →  paid        39.63  EUR       {"qty":3,"sku":"KB-01"}  NULL                    2026-12…+00 │
╰───────────────────────────────────────────────────────────────────────────────────── row 1 of 64 · id bigint · 0 ms ─╯
  NORMAL  shop-local › public.orders  postgres@localhost:5432/shop · PostgreSQL 18.1
 i edit · o new · dd delete · Space select · / find · f filter · K whole value · [ ] tabs · g1 g3 g4 show · ? help
```

### A narrow terminal

`5/6` gives the whole width to the query and to its results. <kbd>Ctrl+w s</kbd> shows the other panels for a moment, and hides them again. This is a terminal of 80 columns and 24 rows:

<!-- screen 80x24: :layout 5/6 -->
```text
╭─ 5 SQL · orders ─────────────────────────────────────────────────────────────╮
│ 1   SELECT * FROM public.orders;                                             │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
╰──────────────────────────────────────────────────────────────────────────────╯
╭─ 6  Results  Structure  Chart  Explain  Relations ───────────────────────────╮
│   ◻ id pk  customer_id fk  status      total  currency  items                │
│   ◻  1064            19 →  paid       348.54  EUR       {"qty":4,"sku":"DK-… │
│   ◻  1063            13 →  refunded   354.86  USD       {"qty":1,"sku":"CB-… │
│   ◻  1062            17 →  refunded   310.49  USD       {"qty":3,"sku":"CB-… │
│   ◻  1061            20 →  cancelled  484.51  EUR       {"qty":1,"sku":"KB-… │
│   ◻  1060             3 →  refunded   346.25  EUR       {"qty":3,"sku":"ST-… │
│   ◻  1059            11 →  cancelled  396.07  USD       {"qty":3,"sku":"CB-… │
│   ◻  1058             4 →  paid       400.91  EUR       {"qty":1,"sku":"MS-… │
│   ◻  1057            10 →  paid       228.27  USD       {"qty":4,"sku":"KB-… │
│   ◻  1056             9 →  paid       365.85  EUR       {"qty":4,"sku":"MS-… │
│   ◻  1055             8 →  refunded   177.76  EUR       {"qty":2,"sku":"DK-… │
│   ◻  1054            22 →  paid        39.63  EUR       {"qty":3,"sku":"KB-… │
╰───────────────────────────────────────────── row 1 of 64 · id bigint · 0 ms ─╯
  NORMAL  shop-local › public.orders  postgres@localhost:5432/shop
 i edit · o new · dd delete · Space select · / find · Ctrl+w s sidebar · ? help
```
