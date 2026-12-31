// Makes the clips of the README: node media/readme/make.ts [name ...]
// It records the real program on a copy of the seed, draws each screen, and writes one GIF for each.
// The name `reveal` makes the files of the reveal video, from the video itself.
// `--mp4 [name ...]` draws the last recordings as videos in out/mp4, twice as large, and no GIF.
import { spawn, spawnSync } from "node:child_process"
import {
  cpSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { extname, join, normalize } from "node:path"
import { fileURLToPath } from "node:url"
import { cloneSeed, dropDatabase, ensureTemplate } from "../../scripts/database.ts"
import { convert } from "../reveal/record/screens.ts"
import { record } from "../reveal/record/terminal.ts"
import { chromium } from "../reveal/tools.ts"
import { type Clip, clips } from "./clips.ts"

const media = fileURLToPath(new URL("..", import.meta.url))
const here = join(media, "readme")
const out = `${join(here, "out")}/`
const bin = fileURLToPath(new URL("../../dist", import.meta.url))

/** The copy of the seed that is shown. The shop of the server is never opened. */
const database = "shop_readme"
const images = 20
/** The colours of `onedark_deep`, which the terminal has around the program. */
const colours = { background: "#1a212e", foreground: "#93a4c3" }
const size = { columns: 112, rows: 36 }
const shellSize = { columns: 104, rows: 26 }

async function recordClip({ name, shell, role, play }: Clip): Promise<void> {
  // A home of its own, so that the files of the person who records are neither read nor shown.
  const home = realpathSync(mkdtempSync(join(tmpdir(), "postuisql-readme-")))
  try {
    const project = join(home, "shop")
    cpSync(join(media, "reveal", "project"), project, { recursive: true })
    const profiles = join(project, ".postuisql", "profiles.toml")
    const text = readFileSync(profiles, "utf8")
    writeFileSync(profiles, text.replaceAll('database = "shop"', `database = "${database}"`))
    const env = {
      HOME: home,
      PATH: `${bin}:/usr/bin:/bin`,
      PGPASSWORD: role ?? "postuisql",
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      LANG: "en_US.UTF-8",
      BASH_SILENCE_DEPRECATION_WARNING: "1",
    }
    const command = shell ? ["/bin/bash", "--norc", "--noprofile"] : [join(bin, "postuisql")]
    const screen = shell ? shellSize : size
    const terminal = record(command, { cwd: project, env, size: screen })
    try {
      await play(terminal)
    } finally {
      terminal.stop()
      const header = { version: 2, width: screen.columns, height: screen.rows }
      const lines = [header, ...terminal.events].map((line) => JSON.stringify(line))
      writeFileSync(`${out}${name}.cast`, `${lines.join("\n")}\n`)
    }
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
  await convert(name, out)
  const file = `${out}${name}.json`
  const content = JSON.parse(readFileSync(file, "utf8"))
  writeFileSync(file, JSON.stringify({ ...content, colours, shell: shell === true }))
}

const types: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".woff2": "font/woff2",
}

function serve(): Promise<string> {
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname.replace(
      "/fonts/",
      "/reveal/node_modules/jetbrains-mono/fonts/webfonts/",
    )
    const file = join(media, normalize(path))
    if (!existsSync(file) || !statSync(file).isFile()) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, { "content-type": types[extname(file)] ?? "text/plain" })
    createReadStream(file).pipe(response)
  })
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
    })
  })
}

/** Draws a clip as a GIF, or as a video for a page that plays one. */
async function draw(url: string, name: string, asVideo: boolean): Promise<void> {
  const { marks } = JSON.parse(readFileSync(`${out}${name}.json`, "utf8")) as {
    marks: Record<string, number>
  }
  const length = (marks.end ?? Number.NaN) - (marks.start ?? Number.NaN)
  const browser = await chromium.launch(
    process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" },
  )
  const page = await browser.newPage()
  page.on("pageerror", (error) => {
    console.error(error)
    process.exit(1)
  })
  await page.goto(`${url}/readme/page.html?clip=${name}&scale=${asVideo ? 2 : 1}`)
  await page.waitForFunction("window.renderAt !== undefined")
  const file = asVideo ? `${out}mp4/${name}.mp4` : join(here, `${name}.gif`)
  const rate = asVideo ? 30 : images
  const filter =
    "split[a][b];[a]palettegen=max_colors=256:stats_mode=full[p];" +
    "[b][p]paletteuse=dither=none:diff_mode=rectangle"
  const encoder = spawn(
    "ffmpeg",
    [
      ...["-v", "error", "-y", "-f", "image2pipe", "-c:v", "png", "-r", String(rate), "-i", "-"],
      ...(asVideo
        ? [
            ...["-c:v", "libx264", "-preset", "slow", "-crf", "16", "-pix_fmt", "yuv420p"],
            ...["-vf", "scale=out_color_matrix=bt709:out_range=tv", "-colorspace", "bt709"],
            ...["-color_primaries", "bt709", "-color_trc", "bt709", "-movflags", "+faststart"],
          ]
        : ["-filter_complex", filter, "-loop", "0"]),
      file,
    ],
    { stdio: ["pipe", "inherit", "inherit"] },
  )
  const ended = new Promise<number | null>((resolve) => encoder.on("close", resolve))
  for (let index = 0; index < length * rate; index += 1) {
    const data = (await page.evaluate(
      `window.renderAt(${index / rate}); document.querySelector("canvas").toDataURL("image/png")`,
    )) as string
    encoder.stdin?.write(Buffer.from(data.slice(data.indexOf(",") + 1), "base64"))
  }
  encoder.stdin?.end()
  await browser.close()
  if ((await ended) !== 0) {
    throw new Error("ffmpeg failed. Its message above says why.")
  }
  const megabytes = (statSync(file).size / 1e6).toFixed(2)
  console.log(`${name}.${asVideo ? "mp4" : "gif"}: ${length.toFixed(1)} s, ${megabytes} MB`)
  if (asVideo) {
    return
  }
  // One picture each second, to look at the clip without playing it.
  const tiles = `3x${Math.ceil(length / 3)}`
  const sheet = ["-vf", `fps=1,scale=800:-1,tile=${tiles}:padding=6`, "-frames:v", "1"]
  ffmpeg(["-i", file, ...sheet, `${out}${name}.png`])
}

function ffmpeg(args: string[]): void {
  const { status } = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { stdio: "inherit" })
  if (status !== 0) {
    throw new Error("ffmpeg failed. Its message above says why.")
  }
}

/** The reveal video as an animated image. Its size, rate and colours keep it below 8 MB. */
function reveal(): void {
  const video = join(media, "reveal", "postuisql-reveal.mp4")
  if (!existsSync(video)) {
    throw new Error("There is no reveal video. Run node media/reveal/reveal.ts first.")
  }
  const filter =
    "fps=10,scale=800:-1:flags=lanczos,split[a][b];" +
    "[a]palettegen=max_colors=96:stats_mode=full[p];" +
    "[b][p]paletteuse=dither=none:diff_mode=rectangle"
  ffmpeg(["-i", video, "-filter_complex", filter, join(here, "postuisql.gif")])
  // The program in its dark theme, near the end of the story.
  const poster = ["-frames:v", "1", "-vf", "scale=1600:-1:flags=lanczos"]
  ffmpeg(["-ss", "32.3", "-i", video, ...poster, join(here, "postuisql.png")])
  cpSync(join(media, "reveal", "postuisql-reveal-720p.mp4"), join(here, "postuisql.mp4"))
  console.log(`postuisql.gif: ${(statSync(join(here, "postuisql.gif")).size / 1e6).toFixed(2)} MB`)
}

/** Runs the work of a few clips at the same time, and says which ones failed. */
async function each(list: readonly Clip[], work: (clip: Clip) => Promise<void>): Promise<void> {
  const waiting = [...list]
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      for (let clip = waiting.shift(); clip !== undefined; clip = waiting.shift()) {
        try {
          await work(clip)
        } catch (error) {
          console.error(`${clip.name}: ${error instanceof Error ? error.message : error}`)
          process.exitCode = 1
        }
      }
    }),
  )
}

if (!existsSync(join(bin, "postuisql"))) {
  throw new Error("There is no dist/postuisql. Run npm run build at the root of the repository.")
}
const asVideo = process.argv.includes("--mp4")
const asked = process.argv.slice(2).filter((name) => name !== "--mp4")
if (asked.includes("reveal")) {
  reveal()
}
const chosen = clips.filter(({ name }) => asked.length === 0 || asked.includes(name))
if (chosen.length === 0) {
  process.exit()
}
mkdirSync(`${out}mp4`, { recursive: true })
if (!asVideo) {
  ensureTemplate()
  dropDatabase(database)
  cloneSeed(database)
  try {
    await each(
      chosen.filter(({ writes }) => !writes),
      recordClip,
    )
    await each(
      chosen.filter(({ writes }) => writes),
      recordClip,
    )
  } finally {
    dropDatabase(database)
  }
}
const url = await serve()
await each(chosen, ({ name }) => draw(url, name, asVideo))
process.exit()
