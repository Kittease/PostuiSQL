// Renders the pictures of the page and joins them: node render.ts [--still <seconds>,... | --check | --sound | --serve]
//   (nothing)           the video at 2560x1440 and at 1280x720, the poster and the contact sheet
//   --still 1,2.5       pictures of these times only, in out/stills
//   --check             whether the frames of the drawing are on those of the program
//   --sound             the sound again, in the videos that are there: no picture is drawn
//   --serve             the page in a browser, with a slider: no picture is written
import { type ChildProcess, spawn, spawnSync } from "node:child_process"
import { createReadStream, existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { extname, join, normalize } from "node:path"
import { fileURLToPath } from "node:url"
import { chromium, type Page } from "playwright-core"
import { duration } from "./page/timeline.js"
import { makeSound } from "./sound.ts"

const here = fileURLToPath(new URL(".", import.meta.url))
const out = join(here, "out")
const fps = 60
/** How many pages draw at the same time. Each one takes about 500 MB. */
const pages = Number(process.env.REVEAL_PAGES ?? 3)
/** The picture that is shown before the video plays: the logo. */
const posterTime = duration - 0.2

const types: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
}
/** The fonts come from their packages. */
const aliases: Record<string, string> = {
  "/fonts/": "/node_modules/jetbrains-mono/fonts/webfonts/",
  "/cal-sans/": "/node_modules/@fontsource/cal-sans/files/",
}

function serve(port = 0): Promise<string> {
  const server = createServer((request, response) => {
    let path = new URL(request.url ?? "/", "http://localhost").pathname
    for (const [from, to] of Object.entries(aliases)) {
      path = path.startsWith(from) ? to + path.slice(from.length) : path
    }
    const file = join(here, normalize(path === "/" ? "/page/index.html" : path))
    if (!existsSync(file)) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, { "content-type": types[extname(file)] ?? "text/plain" })
    createReadStream(file).pipe(response)
  })
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
    })
  })
}

async function open(url: string): Promise<{ page: Page; close: () => Promise<void> }> {
  const browser = await chromium.launch({
    // The Chrome of the system, or the program that CHROME names.
    ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" }),
  })
  const page = await browser.newPage({ viewport: { width: 2560, height: 1440 } })
  page.on("pageerror", (error) => {
    console.error(error)
    process.exit(1)
  })
  await page.goto(url)
  await page.waitForFunction("window.renderAt !== undefined")
  return { page, close: () => browser.close() }
}

/** The picture of a time, as a PNG. */
async function picture(page: Page, time: number): Promise<Buffer> {
  const data = await page.evaluate(async (seconds) => {
    const canvas = document.querySelector("canvas") as HTMLCanvasElement
    ;(window as unknown as { renderAt: (time: number) => void }).renderAt(seconds)
    return canvas.toDataURL("image/png").slice("data:image/png;base64,".length)
  }, time)
  return Buffer.from(data, "base64")
}

function ffmpeg(args: string[]): void {
  const { status } = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { stdio: "inherit" })
  if (status !== 0) {
    throw new Error("ffmpeg failed. Its message above says why.")
  }
}

async function stills(url: string, times: number[], folder: string): Promise<string[]> {
  mkdirSync(folder, { recursive: true })
  const { page, close } = await open(url)
  const files: string[] = []
  for (const time of times) {
    const file = join(folder, `${time.toFixed(2).padStart(5, "0")}.png`)
    writeFileSync(file, await picture(page, time))
    files.push(file)
  }
  await close()
  return files
}

/** Refuses a drawing whose frames are not where the program draws its own. */
async function checkFrames(url: string): Promise<void> {
  const { page, close } = await open(url)
  const { drawn, missed } = (await page.evaluate("window.compareFrames()")) as {
    drawn: number
    missed: number
  }
  await close()
  console.log(
    `Hand-over: ${drawn} pixels of frames in the drawing, ${missed} off those of the app.`,
  )
  if (missed > 0) {
    throw new Error("The drawing and the program do not line up. Run node drawings/draw.ts.")
  }
}

/** Draws every picture, in several pages, and gives them to ffmpeg in their order, with the sound. */
async function video(url: string, sound: string, file: string): Promise<void> {
  const count = Math.round(duration * fps)
  const encoder: ChildProcess = spawn(
    "ffmpeg",
    [
      ...["-v", "error", "-y", "-f", "image2pipe", "-c:v", "png", "-r", String(fps), "-i", "-"],
      ...["-i", sound, "-c:a", "aac", "-b:a", "192k"],
      ...["-c:v", "libx264", "-preset", "slow", "-crf", "19", "-pix_fmt", "yuv420p"],
      ...["-vf", "scale=out_color_matrix=bt709:out_range=tv"],
      ...["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"],
      ...["-movflags", "+faststart", file],
    ],
    { stdio: ["pipe", "inherit", "inherit"] },
  )
  const ended = new Promise<number | null>((resolve) => encoder.on("close", resolve))
  const ready = new Map<number, Buffer>()
  let [next, written] = [0, 0]
  const started = Date.now()
  const work = async () => {
    const { page, close } = await open(url)
    while (next < count) {
      const index = next
      next += 1
      ready.set(index, await picture(page, index / fps))
      for (let data = ready.get(written); data !== undefined; data = ready.get(written)) {
        ready.delete(written)
        written += 1
        if (written % 120 === 0) {
          const seconds = Math.round((Date.now() - started) / 1000)
          console.log(`${written} of ${count} pictures in ${seconds} s`)
        }
        if (encoder.stdin?.write(data) === false) {
          await new Promise((resolve) => encoder.stdin?.once("drain", resolve))
        }
      }
      // The pages that are ahead wait, so that the pictures do not fill the memory.
      while (ready.size > 4 * pages) {
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
    }
    await close()
  }
  await Promise.all(Array.from({ length: pages }, work))
  encoder.stdin?.end()
  if ((await ended) !== 0) {
    throw new Error("ffmpeg failed. Its message above says why.")
  }
}

const option = (name: string) => process.argv.indexOf(name)
if (option("--serve") > 0) {
  console.log(`${await serve(4173)}/?play`)
} else if (option("--check") > 0) {
  await checkFrames(await serve())
  process.exit(0)
} else if (option("--still") > 0) {
  const times = (process.argv[option("--still") + 1] ?? "0").split(",").map(Number)
  const files = await stills(await serve(), times, join(out, "stills"))
  console.log(files.join("\n"))
  process.exit(0)
} else if (option("--sound") > 0) {
  const sound = makeSound()
  for (const name of ["postuisql-reveal", "postuisql-reveal-720p"]) {
    const [file, next] = [join(here, `${name}.mp4`), join(out, `${name}.mp4`)]
    ffmpeg([
      ...["-i", file, "-i", sound, "-map", "0:v", "-map", "1:a", "-c:v", "copy"],
      ...["-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", next],
    ])
    renameSync(next, file)
    console.log(file)
  }
  process.exit(0)
} else {
  const url = await serve()
  await checkFrames(url)
  const large = join(here, "postuisql-reveal.mp4")
  await video(url, makeSound(), large)
  ffmpeg([
    ...["-i", large, "-vf", "scale=1280:720:flags=lanczos", "-c:v", "libx264", "-preset", "slow"],
    ...["-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "copy", "-movflags", "+faststart"],
    join(here, "postuisql-reveal-720p.mp4"),
  ])
  ffmpeg(["-ss", String(posterTime), "-i", large, "-frames:v", "1", join(here, "poster.png")])
  // One picture every second, from the video itself.
  ffmpeg([
    ...[
      "-i",
      large,
      "-vf",
      `fps=1:round=up,scale=640:-1,tile=5x${Math.ceil(duration / 5)}:padding=8:color=gray`,
    ],
    ...["-frames:v", "1", join(here, "review.png")],
  ])
  console.log(`${large}\n${join(here, "poster.png")}\n${join(here, "review.png")}`)
  process.exit(0)
}
