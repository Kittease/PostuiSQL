# The clips of the README

`postuisql.gif` is the [reveal video](../reveal/README.md) as an animated image. The others show one feature each: the real program, on a copy of the seed, in `onedark_deep`.

## Make them again

```sh
npm ci --prefix media/reveal && node media/readme/make.ts
```

It needs Docker with the development database (`npm run db:up`), Google Chrome, `ffmpeg`, `jq`, Node 24 and the program in `dist/` (`npm run build`). It takes about a minute. The names of a few clips make only those: `node media/readme/make.ts edit charts`.

After a change of the reveal video, `node media/readme/make.ts reveal` makes `postuisql.gif`, `postuisql.mp4` and `postuisql.png` from it. It is left out of the command above, because it needs the video, which is not in git.

`node media/readme/make.ts --mp4` draws the last recordings as videos in `out/mp4/`, twice as large and without sound, to upload by hand where a page plays a video. They are not in git, and no GIF changes.

## How it is made

- `clips.ts` has what is typed in each clip, with its pauses: a clip plays at the speed of its recording.
- `make.ts` records with the recorder of the reveal video, on a database `shop_readme` that it drops at the end. `edit` runs last, since it changes rows.
- `page.js` draws the program, and below it the keys that were pressed. The newest is the brightest. In a shell, a key goes away after two seconds.
- `out/<name>.png` has one picture for each second: look at it after a change.
