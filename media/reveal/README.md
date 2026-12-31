# The reveal video

39 seconds that show PostuiSQL: a pen draws the borders of its six panels, they come together, and the program takes their place. [storyboard.md](storyboard.md) says what happens when.

## Render it

```sh
node media/reveal/reveal.ts
```

It needs Docker, Google Chrome, `ffmpeg` and Node 24. It installs the tools of this directory, builds the program if `dist/postuisql` is missing, records it, plots the sheets, and writes here:

| File | What it is |
| --- | --- |
| `postuisql-reveal.mp4` | 2560x1440, 60 images per second, H.264, with its sound in AAC |
| `postuisql-reveal-720p.mp4` | The same at 1280x720 |
| `poster.png` | The picture to show before it plays |
| `review.png` | One picture for each second |

They are not in git, nor is `out/`, which holds the recordings. Build the program again first when it has changed: `npm run build`.

`REVEAL_PAGES=1` draws with one page of Chrome instead of three, on a machine that is short of memory. `CHROME` names another Chrome.

## How it is made

1. `record/record.ts` runs the real program in a terminal of 132x36, on a copy of the seed that it drops afterwards, and types the keys of `record/keys.ts`. Each byte is kept with its time in `out/app.cast`, which `asciinema play` reads too.
2. `record/screens.ts` has xterm.js read these bytes, and keeps each screen as cells with their colours.
3. `drawings/draw.ts` plots the sheets in `drawings/*.svg` from these screens: the border of each panel, at the scale of the cells, and nothing in it. The sheets follow the [Plotter skill](https://github.com/pasqualevitiello/plotter).
4. `page/main.js` draws the picture of a given time, and reads no clock: the same time always gives the same picture. The text is set again for each picture, so it is sharp when the camera is close.
5. `sound.ts` computes every sound, with no sample: a calm music, and a few effects over it. The times of the effects come from `page/timeline.js` and from the keys that were recorded, so they follow a change of either.
6. `render.ts` asks Chrome for every picture and gives them to `ffmpeg` with the sound. It first checks that each pixel of the frames in the drawings is on a frame of the program.

Nothing here is a dependency of PostuiSQL, and `npm run verify` needs none of it.

## Change it

| To change | Edit | Then run, from this directory |
| --- | --- | --- |
| What is typed | `record/keys.ts` | `node reveal.ts` |
| Times, captions, zooms | `page/timeline.js` | `node render.ts` |
| The sounds | `sound.ts` | `node sound.ts` to hear `out/sound.wav` (`--music` or `--effects` for one of the two), then `node render.ts --sound` |
| The look of the sheets | `drawings/draw.ts` | `node drawings/draw.ts`, then `node render.ts` |
| Settings of the program | `home/.postuisql/config.toml` | `node reveal.ts` |
| The logo | `wordmark.svg`, a copy of `assets/logo/wordmark-dark.svg` | `node render.ts` |

- `node render.ts --serve` opens a player: it prints its address. The space bar stops it, and the slider goes to a time.
- `node render.ts --still 12,24.5` writes the pictures of these times in `out/stills`.
- `node record/peek.ts review 0.5` prints what the program showed half a second after a mark.
- After a change of the drawings, run `scripts/check.py` of the Plotter skill on `drawings/*.svg`. It warns that the sheets are sparse, with no label: this is wanted.

The fonts are JetBrains Mono and Cal Sans, both under the SIL Open Font License, from their npm packages.
