// Draws a clip of the README at a given time: the program, and below it the keys that were pressed.
import { cell } from "/reveal/cells.js"
import { drawScreen, screenAt } from "/reveal/page/terminal.js"

const asked = new URLSearchParams(location.search)
const name = asked.get("clip")
/** The pixels for each unit of the drawing: 2 for a video, whose text is then sharper. */
const scale = Number(asked.get("scale") ?? 1)
const recording = await (await fetch(`/readme/out/${name}.json`)).json()
await Promise.all(
  ["400 28px", "700 28px", "italic 400 28px"].map((font) =>
    document.fonts.load(`${font} "JetBrains Mono"`),
  ),
)

const width = 1000
const margin = 12
/** The keys have a line of their own, unless the clip shows none. */
const foot = recording.keys.length > 0 ? 52 : margin
const size = (width - 2 * margin) / (recording.columns * cell.width)
const height = Math.round((margin + recording.height * cell.height * size + foot) / 2) * 2
const canvas = document.querySelector("canvas")
canvas.width = width * scale
canvas.height = height * scale
const ctx = canvas.getContext("2d")

const start = recording.marks.start

/** The colours around the program: those of its first cell, since a theme fills the whole screen. */
function coloursOf(screen) {
  const first = recording.rows[screen.rows[0]]?.[0]
  const painted = first === undefined ? null : recording.styles[first[3]][1]
  if (typeof painted !== "string") {
    return recording.colours
  }
  const [red, green, blue] = [1, 3, 5].map((at) => Number.parseInt(painted.slice(at, at + 2), 16))
  const isLight = 0.3 * red + 0.6 * green + 0.1 * blue > 128
  return { background: painted, foreground: isLight ? "#383a42" : recording.colours.foreground }
}

/** The keys, in their order. The same key pressed again and again is one key. */
const chips = []
for (const [at, key] of recording.keys.filter(([at]) => at >= start)) {
  const last = chips.at(-1)
  if (last?.key === key) {
    last.presses.push(at - start)
  } else {
    chips.push({ key, presses: [at - start] })
  }
}

const chipFont = '700 17px "JetBrains Mono"'

/** The last keys that were pressed, from the right. The newest is the brightest. */
function drawKeys(time, { background, foreground }) {
  ctx.font = chipFont
  ctx.textAlign = "center"
  ctx.lineWidth = 1.5
  const pressed = chips.filter(({ presses }) => presses[0] <= time)
  let right = width - margin - 2
  for (const [age, { key, presses }] of pressed.reverse().entries()) {
    const wide = Math.max(34, ctx.measureText(key).width + 22)
    if (right - wide < margin || age > 7) {
      break
    }
    const last = presses.findLast((at) => at <= time) ?? 0
    // In a shell, what is typed next is on the screen: the key would look like the last one.
    if (recording.shell && time - last > 2) {
      break
    }
    const fresh = age === 0 && time - last < 0.18
    const middle = height - foot / 2 + 1
    ctx.globalAlpha = age === 0 ? 1 : 0.45
    ctx.beginPath()
    ctx.roundRect(right - wide, middle - 16, wide, 32, 7)
    ctx.strokeStyle = foreground
    ctx.fillStyle = foreground
    if (fresh) {
      ctx.fill()
      ctx.fillStyle = background
    } else {
      ctx.stroke()
    }
    ctx.fillText(key, right - wide / 2, middle + 6)
    ctx.globalAlpha = 1
    right -= wide + 8
  }
}

window.renderAt = (time) => {
  const screen = screenAt(recording, start + time)
  const colours = coloursOf(screen)
  ctx.fillStyle = colours.background
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  // The program is drawn at its real size, so that its lines stay on whole pixels.
  const edge = margin * scale
  drawScreen(ctx, recording, screen, { x: edge, y: edge, size: size * scale, ...colours })
  ctx.save()
  ctx.scale(scale, scale)
  drawKeys(time, colours)
  ctx.restore()
}
