# The videos of the README

The first one is the [reveal video](../reveal/README.md). The others show one feature each: the real program, on a copy of the seed, in `onedark_deep`. They are not in git: GitHub holds them, and the README has their addresses.

## Make them again

```sh
npm ci --prefix media/reveal && node media/readme/make.ts
```

It needs Docker with the development database (`npm run db:up`), Google Chrome, `ffmpeg`, `jq`, Node 24 and the program in `dist/` (`npm run build`). It writes the videos in `out/mp4/`. The names of a few clips make only those: `node media/readme/make.ts edit charts`.

After a change of the reveal video, `node media/readme/make.ts reveal` copies it to `out/mp4/postuisql.mp4`. It is left out of the command above, because it needs the video, which is not in git.

`node media/readme/make.ts --gif` draws the last recordings as GIFs in `out/gif/`, half as large, for a page that plays no video.

## Put them in the README

1. Drop the file in the comment box of an issue or a pull request on GitHub. A video must be smaller than 10 MB.
2. Copy the address it gives, `https://github.com/user-attachments/assets/…`. The comment does not have to be sent.
3. In `README.md`, replace the address in the section of the feature. It must be alone on its line, with an empty line before and after: GitHub then shows a player.
4. Do not describe the video. The paragraph above it explains the feature and its keys, and must be enough for those who cannot see the video.

## How it is made

- `clips.ts` has what is typed in each clip, with its pauses: a clip plays at the speed of its recording.
- `make.ts` records with the recorder of the reveal video, on a database `shop_readme` that it drops at the end. `edit` runs last, since it changes rows.
- `page.js` draws the program, and below it the keys that were pressed. The newest is the brightest. In a shell, a key goes away after two seconds.
- `out/<name>.png` has one picture for each second: look at it after a change.
