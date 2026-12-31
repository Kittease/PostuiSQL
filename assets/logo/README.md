# The logo

An elephant whose eyes are the prompt of a terminal: `>` and `_`. The `_` blinks like a cursor, so the elephant winks.

It was drawn for PostuiSQL and contains nothing of the PostgreSQL logo. PostuiSQL is not affiliated with the PostgreSQL project. Keep it that way: do not edit it towards the elephant of PostgreSQL, whose [trademark policy](https://www.postgresql.org/about/policies/trademarks/) refuses modified copies without approval.

| File | Use |
| --- | --- |
| `logo.svg` | Everywhere from 48 pixels up |
| `logo-animated.svg` | The same, with a cursor that blinks. It stays still when the reader asks for reduced motion |
| `logo-small.svg`, `logo-small-animated.svg` | Below 48 pixels: a drawing of its own, with larger eyes |
| `logo-pixel.svg`, `logo-pixel-animated.svg` | The pixel version, for 16 pixels and its multiples. The interface has a smaller one of its own, in `src/ui/logo.ts`, faded and still, where the first rows will be |
| `logo-mono.svg` | One ink, `currentColor`: put it inside the page, since an `<img>` shows it in black |
| `wordmark.svg`, `wordmark-dark.svg` | With the name, for a light and for a dark background |
| `logo-32.png` to `logo-1024.png` | Where SVG is refused. 32 is the small drawing |
| `favicon.ico` | 16, 32 and 48 pixels |
| `social-preview.png` | The social preview of the repository, made from `social-preview.html` |
| `logo.txt` | For a terminal: 6 lines of 14 columns |
| `review.html`, `review.png`, `variations/` | The proposals that were compared: A became `logo.svg`, and C became `logo-pixel.svg` |

The logo has no dark version: it reads on both. The blues are `#4f7ff2` for the head and `#2f56c6` for the ears.

## Make the exports again

The SVG files are the source. In a directory outside the repository, install a renderer with `npm install @resvg/resvg-js`, then save this as `export.mjs`:

```js
import { readFileSync, writeFileSync } from "node:fs"
import { Resvg } from "@resvg/resvg-js"

const [svg, width, png] = process.argv.slice(2)
const image = new Resvg(readFileSync(svg, "utf8"), { fitTo: { mode: "width", value: Number(width) } })
writeFileSync(png, image.render().asPng())
```

Run `node export.mjs logo.svg 512 logo-512.png` for each size, with `logo-small.svg` for 16 and 32. The icon joins three of them:

```sh
ffmpeg -i logo-16.png -i logo-32.png -i logo-48.png -map 0 -map 1 -map 2 -c:v png favicon.ico
```

`social-preview.png` is a screenshot of `social-preview.html` in Chrome, in a window of 1280x640. `review.html` holds a copy of `logo-mono.svg` and of `logo.txt`, because a page opened from the disk cannot read them.
