# Storyboard

29.9 seconds, 2560x1440, 60 images per second, no sound. The times are those of `page/timeline.js`, which is what the video follows.

The idea: **the drawing is the interface.** Each sheet is plotted from the panel that the program drew on the seed, cell by cell. When the sheets come together, the program takes their place without anything moving.

## 1. The plotter, 0.0 to 5.15 s, on One Light

Paper `#fafafa`, ink `#383a42`. One pen draws one sheet after the other, in the order of the panels. The camera follows it from sheet to sheet.

| Time | Sheet | What is drawn, and the relationship it shows |
| --- | --- | --- |
| 0.1 | 1 Profiles | Two connections on one axis, a single one open |
| 0.95 | 2 Schema | Tables hang from their schema, and their row counts end on one line |
| 1.85 | 3 Changes | Three marks on one axis: changed, new, deleted |
| 2.65 | 4 Queries & reports | A folder of queries, and a report beside it |
| 3.5 | 5 SQL | Line numbers count from the line of the cursor |
| 4.3 | 6 Results | Five tabs over one grid, whose columns hold every row |

## 2. The assembly, 5.15 to 7.8 s

| Time | What happens |
| --- | --- |
| 5.15 | The camera steps back: the six sheets float at six depths |
| 5.95 | They come together. The near ones travel further on the screen than the far ones, while the camera turns to face them and moves in |
| 7.4 | The panels stand edge to edge. Dimensions and labels are gone, the frames and the lines of text stay |
| 7.45 | The frames of the drawing become those of the program, in the same place |

The 3D is only that of the camera and of the place of whole sheets. Every sheet stays flat.

## 3. The program, 7.4 to 27.65 s

A morning with the database of a shop: look, change, understand, share.

| Time | Beat | Keys | Caption |
| --- | --- | --- | --- |
| 7.4 | Connect, find a table | `Enter` `g2` `/event` `Enter` | Connect. Find a table. |
| 8.75 | A million rows | `j` held, `G` | A million rows, to the very last |
| 10.1 | Search in the rows | `/paid` | Search in the rows |
| 10.9 | Sort, filter builder | `s` `s` `F` | Sort and filter. The SQL follows. |
| 12.9 | Edit with suggestions, new row, delete | `i` `o` `dd` | Edit in place. Nothing is written yet. |
| 15.05 | Changes, review, apply | `g3` `a` `Enter` | Read the SQL, then apply it |
| 16.65 | Foreign key, and back | `gd` `Ctrl+o` | Follow a foreign key, and back |
| 17.75 | Relations | `]` `]d` | See how the tables relate |
| 18.75 | Editor: suggestions, format, run | `i` `Tab` `gg=G` `Enter` | Write SQL with vim keys |
| 21.1 | Export | `:export csv` | Export what you see |
| 21.9 | Plan | `:explain analyze` | See where the time goes |
| 22.85 | Snippet and its chart | `Enter` | Saved queries draw their chart |
| 23.65 | Report | `:report sales` | Reports, from files you can share |
| 24.65 | One Dark | `:set theme.…` | Every colour is a setting |
| 25.55 | Command line | `postuisql query … --format json` | Agents can read. Writing needs --write. |

## 4. The end card, 27.65 to 29.9 s

Back on paper: the logo, the name, `npm install -g postuisql`, the address of the repository.
