// The whole video in one function of the time: `renderAt(seconds)` draws a picture, and nothing
// here reads a clock. Opened with `?play`, the page is a player to look at it.
import { cell, line, middle, origin, stage } from "../cells.js"
import { drawnOf, penAt, readDrawing } from "./pen.js"
import { drawScreen, screenAt } from "./terminal.js"
import { app, assembly, duration, endCard, sheets } from "./timeline.js"

const canvas = document.querySelector("canvas")
const { width, height } = canvas
const picture = canvas.getContext("2d")
/** What is drawn on: the picture, or a layer that is put on it afterwards. */
let ctx = picture
const layer = new OffscreenCanvas(width, height).getContext("2d")

/** The sheets are on the paper of One Light, which is the background of the program too. */
const oneLight = { paper: "#fafafa", ink: "#383a42" }
/** The colours of the social preview. */
const card = { paper: "#10121a", ink: "#c5c9d6" }

const clamp = (value) => Math.max(0, Math.min(1, value))
const mix = (from, to, share) => from + (to - from) * share
/** How far a time is between two others, from 0 to 1. */
const between = (time, from, to) => clamp((time - from) / (to - from))
const smooth = (x) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2)
const settle = (x) => 1 - (1 - x) ** 3
const gentle = (x) => -(Math.cos(Math.PI * x) - 1) / 2

const json = async (url) => (await fetch(url)).json()
const [drawings, wordmark, recording] = await Promise.all([
  Promise.all(sheets.map(({ file }) => readDrawing(`/drawings/${file}.svg`))),
  fetch("/wordmark.svg").then((response) => response.text()),
  json("/out/app.json"),
  document.fonts.load('28px "JetBrains Mono"', "a●◻"),
  document.fonts.load('700 28px "JetBrains Mono"'),
  document.fonts.load('italic 28px "JetBrains Mono"'),
  document.fonts.load('28px "Cal Sans"'),
])

// ---------------------------------------------------------------- The sheets, and the camera

/** The middle of the program in the picture: the camera turns around it. */
const center = {
  x: origin.x + (recording.columns * cell.width) / 2,
  y: origin.y + (recording.height * cell.height) / 2,
}
/** How far the eye is from the picture, in pixels. */
const eye = 2600

/** How much further apart the pieces are than the panels, from the middle of the program. */
const apart = { x: 1.13, y: 1.3 }

const placed = drawings.map((drawing, index) => {
  const [column, row, columns, rows] = drawing.cells
  const at = {
    x: origin.x + column * cell.width + middle.x - center.x,
    y: origin.y + row * cell.height + middle.y - center.y,
  }
  const size = { x: (columns - 1) * cell.width, y: (rows - 1) * cell.height }
  return {
    ...{ drawing, at, size, timing: sheets[index] },
    middle: { x: at.x + size.x / 2, y: at.y + size.y / 2 },
  }
})

/** The camera is turned a little, always the same way, until the pieces come together. */
const turned = { across: 11, along: -7 }
const distance = (zoom) => Math.log(eye / zoom)

/** Where the camera is, and when: it stays from `from` to `to`, and goes straight to the next. */
const stops = [
  ...placed.map(({ size, middle: { x, y }, timing }) => {
    // The camera stays far: it only leans towards the piece that is drawn.
    const zoom = size.x < 1000 ? 0.98 : 0.86
    return {
      ...{ from: timing.seen[0], to: timing.seen[1], x: x * apart.x * 0.5, ...turned },
      // The program is a little above the middle of the picture, and a sheet that is alone is not.
      ...{ y: y * apart.y * 0.6 - (height / 2 - center.y) / zoom, z: 0 },
      distance: distance(zoom),
    }
  }),
  {
    ...{ from: assembly.far[0], to: assembly.far[1], x: 0, y: -80, z: 0, ...turned },
    distance: distance(0.74),
  },
  {
    ...{ from: assembly.landed - 0.35, to: Number.POSITIVE_INFINITY, x: 0, y: 0, z: 0 },
    ...{ across: 0, along: 0, distance: distance(1) },
  },
]

function stopAt(time) {
  const next = stops.findIndex((stop) => stop.from > time)
  if (next <= 0) {
    return stops.at(next)
  }
  const [from, to] = [stops[next - 1], stops[next]]
  const share = between(time, from.to, to.from)
  const view = {}
  for (const key of ["x", "y", "z", "across", "along", "distance"]) {
    view[key] = mix(from[key], to[key], share)
  }
  return view
}

/** The camera never stops short: its place is the mean of where it is a moment before and after. */
function cameraAt(time) {
  const view = { x: 0, y: 0, z: 0, across: 0, along: 0, distance: 0 }
  const count = 48
  for (let index = 0; index < count; index += 1) {
    const share = (index + 0.5) / count
    const weight = (1 - Math.cos(2 * Math.PI * share)) / count
    const stop = stopAt(time + mix(-0.35, 0.35, share))
    for (const key of Object.keys(view)) {
      view[key] += stop[key] * weight
    }
  }
  return view
}

/** Gives the place on the picture of a point of a sheet, in pixels from the corner of its panel. */
function projection({ middle: own, at, timing }, camera, spread) {
  const radians = (degrees) => (degrees * Math.PI) / 180
  const [a, b] = [radians(camera.across), radians(camera.along)]
  const offset = {
    x: at.x + own.x * (apart.x - 1) * spread - camera.x,
    y: at.y + own.y * (apart.y - 1) * spread - camera.y,
  }
  const z = timing.depth * spread - camera.z
  return (px, py) => {
    const [x, y] = [px + offset.x, py + offset.y]
    const turnedX = x * Math.cos(a) + z * Math.sin(a)
    const deep = z * Math.cos(a) - x * Math.sin(a)
    const turnedY = y * Math.cos(b) - deep * Math.sin(b)
    const scale = eye / (Math.exp(camera.distance) - y * Math.sin(b) - deep * Math.cos(b))
    return [center.x + turnedX * scale, center.y + turnedY * scale]
  }
}

function strokeAll(points, place) {
  ctx.beginPath()
  for (const [index, point] of points.entries()) {
    const [x, y] = place(...point)
    if (index === 0) {
      ctx.moveTo(x, y)
    } else {
      ctx.lineTo(x, y)
    }
  }
}

/** The pen, and the rail that carries it. */
function drawPen([x, y], alpha) {
  ctx.lineWidth = 3
  ctx.globalAlpha = 0.14 * alpha
  ctx.beginPath()
  ctx.moveTo(x, 0)
  ctx.lineTo(x, y - 13)
  ctx.moveTo(x, y + 13)
  ctx.lineTo(x, height)
  ctx.stroke()
  ctx.globalAlpha = alpha
  ctx.beginPath()
  ctx.arc(x, y, 13, 0, 7)
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(x, y, 4, 0, 7)
  ctx.fill()
}

/** Each piece slides straight to its place, one just after the other. */
function spreadOf(index, time) {
  const from = assembly.together + index * 0.05
  return 1 - smooth(between(time, from, assembly.landed - 0.5 + index * 0.05))
}

function drawSheets(time, framesOnly = false) {
  const camera = cameraAt(time)
  ctx.strokeStyle = oneLight.ink
  ctx.fillStyle = oneLight.ink
  ctx.lineCap = "butt"
  ctx.lineJoin = "round"
  const places = placed.map((sheet, index) => {
    const project = projection(sheet, camera, spreadOf(index, time))
    const { left, top, scale } = sheet.drawing
    return (x, y) => project((x - left) / scale, (y - top) / scale)
  })
  // The far pieces first.
  const order = placed.map((_, index) => index).sort((a, b) => sheets[a].depth - sheets[b].depth)
  for (const index of order) {
    const { drawing, timing } = placed[index]
    const place = places[index]
    ctx.lineWidth = mix(3.5, line, between(time, assembly.together, assembly.landed))
    // The place of a piece is there before it is drawn: the camera goes from one to the next.
    if (time < timing.to) {
      ctx.globalAlpha = 0.16 * between(time, 0, 0.5)
      for (const mark of drawing.marks) {
        strokeAll(mark.points, place)
        ctx.stroke()
      }
    }
    const pen = drawing.length * gentle(between(time, timing.from, timing.to))
    for (const mark of time < timing.from ? [] : drawing.marks) {
      if (mark.start > pen) {
        break
      }
      if (framesOnly && mark.part !== "frame") {
        continue
      }
      ctx.globalAlpha = mark.opacity
      strokeAll(drawnOf(mark, pen), place)
      ctx.stroke()
      if (mark.filled && pen >= mark.start + mark.length) {
        ctx.fill()
      }
    }
  }
  // One pen for all: between two pieces, it goes from the end of one to the start of the other.
  const last = sheets.at(-1).to
  const current = Math.max(
    0,
    sheets.findLastIndex(({ from }) => from <= time),
  )
  const { drawing, timing } = placed[current]
  const share = gentle(between(time, timing.from, timing.to))
  let at = places[current](...penAt(drawing, drawing.length * share))
  if (time > timing.to && current < sheets.length - 1) {
    const next = places[current + 1](...penAt(placed[current + 1].drawing, 0))
    const moved = smooth(between(time, timing.to, sheets[current + 1].from))
    at = at.map((value, axis) => mix(value, next[axis], moved))
  }
  const shown = between(time, 0, 0.15) * (1 - between(time, last, last + 0.3))
  if (shown > 0) {
    drawPen(at, shown)
  }
  ctx.globalAlpha = 1
}

// ---------------------------------------------------------------- The program

const clipAt = (time) => app.findLast((clip) => clip.from <= time) ?? app[0]
const recordedAt = (clip, time) => recording.marks[clip.mark] + clip.in + (time - clip.from)

const screenOf = (time) => screenAt(recording, recordedAt(clipAt(time), time))

/** The background of the program on a screen: that of its first cell. */
const backgroundOf = ({ rows }) => recording.styles[recording.rows[rows[0]][0][3]][1]

/** The colours of what is around the program: its background, and an ink that is read on it. */
function themeOf(screen) {
  const paper = backgroundOf(screen)
  const isLight = Number.parseInt(paper.slice(3, 5), 16) > 128
  return { paper, ink: isLight ? "#383a42" : "#eef1f8" }
}

/** Each moment, in the video, when the program takes other colours, and how long they spread. */
const changes = (() => {
  const clip = app.at(-1)
  const begins = recordedAt(clip, clip.from)
  const found = []
  let paper = backgroundOf(screenOf(clip.from))
  for (const screen of recording.screens) {
    const at = clip.from + screen.at - begins
    if (at > clip.from && at < clip.to && backgroundOf(screen) !== paper) {
      paper = backgroundOf(screen)
      found.push(at)
    }
  }
  return found.map((at, index) => {
    return { at, length: Math.min(0.6, (found[index + 1] ?? clip.to) - at) }
  })
})()

/** The place of the first cell, and the zoom, when the camera looks at a cell or at the whole. */
function placeOf({ column, row, zoom }) {
  if (column !== undefined) {
    // The cell is in the middle of what the caption leaves free.
    return { x: width / 2 - column * cell.width * zoom, y: 580 - row * cell.height * zoom, zoom }
  }
  return zoom === 1
    ? { ...origin, zoom }
    : { x: (width - recording.columns * cell.width * zoom) / 2, y: 24, zoom }
}

/** Where the program is in the picture: it takes 0.7 s to go from one place to the next. */
function lookAt(time) {
  let look = placeOf(app[0].look)
  for (const clip of app) {
    if (clip.look !== undefined && clip.from <= time) {
      const share = smooth(between(time, clip.from, clip.from + 0.7))
      const [from, to] = [look, placeOf(clip.look)]
      look = {}
      for (const key of ["x", "y", "zoom"]) {
        look[key] = mix(from[key], to[key], share)
      }
    }
  }
  return look
}

function drawProgram(time, theme) {
  const { x, y, zoom } = lookAt(time)
  drawScreen(ctx, recording, screenOf(time), {
    ...{ x, y, size: zoom, foreground: theme.ink, background: theme.paper },
  })
}

const captionFont = '104px "Cal Sans"'
const keyFont = '700 50px "JetBrains Mono"'
/** Where the caption and the keys are: at the two ends of one line, at the bottom. */
const foot = { left: 100, right: width - 100, middle: 1338, fades: [1130, 1270] }

/** The keys that are pressed in a clip. A key that is pressed again has one place for all. */
function keysOf(clip) {
  const from = recordedAt(clip, clip.from)
  ctx.font = keyFont
  const keys = []
  for (const [at, key] of recording.keys) {
    const pressed = clip.from + at - from
    if (at < from || at >= from + clip.length) {
      continue
    }
    if (keys.at(-1)?.key === key) {
      keys.at(-1).presses.push(pressed)
    } else {
      keys.push({ key, presses: [pressed], wide: Math.max(92, ctx.measureText(key).width + 50) })
    }
  }
  return keys
}

/** What the caption of each clip says. A clip without one continues the clip before. */
const captions = []
for (const clip of app.slice(1)) {
  if (clip.caption === undefined) {
    captions.at(-1).keys.push(...keysOf(clip))
  } else {
    const { caption: said, from, replaces, inserts } = clip
    const insertsAt = from + clip.insertsAt
    captions.push({ text: said, from, keys: keysOf(clip), replaces, inserts, insertsAt })
  }
}

/** The keys end on the right. Each one is pale until it is pressed. */
function drawKeys({ keys }, time, theme, alpha) {
  let left = foot.right - keys.reduce((sum, { wide }) => sum + wide + 18, -18)
  ctx.font = keyFont
  ctx.textAlign = "center"
  ctx.textBaseline = "alphabetic"
  ctx.lineWidth = 3
  for (const { key, presses, wide } of keys) {
    const pressed = settle(between(time, presses[0], presses[0] + 0.12))
    const last = presses.findLast((at) => at <= time) ?? Number.POSITIVE_INFINITY
    const push = 1 - 0.1 * Math.sin(Math.PI * between(time, last, last + 0.2))
    ctx.save()
    ctx.translate(left + wide / 2, foot.middle)
    ctx.scale(push, push)
    ctx.globalAlpha = alpha * mix(0.3, 1, pressed)
    ctx.beginPath()
    ctx.roundRect(-wide / 2, -46, wide, 92, 18)
    ctx.strokeStyle = theme.ink
    ctx.stroke()
    ctx.fillStyle = theme.ink
    ctx.fillText(key, 0, 18)
    ctx.restore()
    left += wide + 18
  }
}

/** The caption. A word can become another: its letters come one by one, and the rest makes room. */
function drawWords({ text, replaces, inserts, insertsAt }, time, theme, alpha, rise) {
  ctx.textAlign = "left"
  ctx.textBaseline = "alphabetic"
  ctx.font = captionFont
  ctx.fillStyle = theme.ink
  ctx.globalAlpha = alpha
  const line = foot.middle + 36 + rise
  if (inserts === undefined) {
    ctx.fillText(text, foot.left, line)
    return
  }
  const [head, tail] = text.split(inserts)
  const wide = (words) => ctx.measureText(words).width
  const share = smooth(between(time, insertsAt, insertsAt + 0.5))
  ctx.fillText(head, foot.left, line)
  ctx.fillText(tail, foot.left + mix(wide(head + replaces), wide(head + inserts), share), line)
  const letters = (word, from, draw) => {
    for (const [index, letter] of [...word].entries()) {
      const moved = settle(between(time, from + index * 0.03, from + index * 0.03 + 0.25))
      const { shown, y } = draw(moved)
      ctx.globalAlpha = alpha * shown
      ctx.fillText(letter, foot.left + wide(head + word.slice(0, index)), line + y)
    }
  }
  letters(replaces, insertsAt, (moved) => ({ shown: 1 - moved, y: -56 * moved }))
  letters(inserts, insertsAt + 0.14, (moved) => ({ shown: moved, y: 56 * (1 - moved) }))
}

/** The caption on the left and the keys on the right, over a background that fades upwards. */
function drawFoot(time, theme) {
  const index = captions.findLastIndex(({ from }) => from <= time)
  if (index < 0) {
    return
  }
  const caption = captions[index]
  const before = captions[index - 1]
  const age = time - caption.from
  const alpha = ctx.globalAlpha
  const veil = ctx.createLinearGradient(0, foot.fades[0], 0, foot.fades[1])
  veil.addColorStop(0, `${theme.paper}00`)
  veil.addColorStop(1, `${theme.paper}f5`)
  ctx.globalAlpha = alpha * (before === undefined ? between(age, 0, 0.4) : 1)
  ctx.fillStyle = veil
  ctx.fillRect(0, foot.fades[0], width, height - foot.fades[0])

  // The caption before leaves first, so that two are never read together.
  const leaves = before === undefined ? 0 : 1 - between(age, 0, 0.13)
  const comes = settle(between(age, 0.13, 0.5))
  if (leaves > 0) {
    drawKeys(before, time, theme, alpha * leaves)
  }
  drawKeys(caption, time, theme, alpha * comes)
  if (caption.inserts !== undefined) {
    drawWords(caption, time, theme, alpha, 0)
  } else if (leaves > 0) {
    drawWords(before, time, theme, alpha * leaves, 0)
  } else {
    drawWords(caption, time, theme, alpha * comes, 30 * (1 - comes))
  }
  ctx.globalAlpha = alpha
}

function paper(theme) {
  ctx.fillStyle = theme.paper
  ctx.fillRect(0, 0, width, height)
}

/** The program at a time, in the colours it has then. */
function drawMoment(time) {
  const theme = themeOf(screenOf(time))
  paper(theme)
  drawProgram(time, theme)
  drawFoot(time, theme)
}

function drawApp(time) {
  // New colours spread from the list of themes, over the last picture in the colours before.
  const change = changes.findLast(({ at }) => at <= time)
  if (change === undefined || time >= change.at + change.length) {
    drawMoment(time)
    return
  }
  drawMoment(change.at - 0.001)
  const { x, y, zoom } = lookAt(time)
  const from = { x: x + 108 * cell.width * zoom, y: y + 24 * cell.height * zoom }
  const spread = gentle(between(time, change.at, change.at + change.length))
  ctx.save()
  ctx.beginPath()
  ctx.arc(from.x, from.y, Math.hypot(width, height) * spread, 0, 7)
  ctx.clip()
  drawMoment(time)
  ctx.restore()
}

/** Draws on the layer, and gives it back: it is then put on the picture as a whole. */
function onLayer(draw) {
  ctx = layer
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = "source-over"
  draw()
  ctx = picture
  return layer.canvas
}

/** The drawing becomes the program from left to right: the lines give way to the words. */
function drawHandOver(time) {
  paper(oneLight)
  drawSheets(time)
  const share = gentle(between(time, assembly.landed, assembly.handedOver))
  const soft = 420
  const edge = mix(-soft, width + soft * 0.4, share)
  const program = onLayer(() => {
    drawApp(time)
    const mask = ctx.createLinearGradient(edge, 0, edge + soft, soft * 0.4)
    mask.addColorStop(0, "#000f")
    mask.addColorStop(1, "#0000")
    ctx.globalCompositeOperation = "destination-in"
    ctx.fillStyle = mask
    ctx.fillRect(0, 0, width, height)
  })
  ctx.drawImage(program, 0, 0)
}

// ---------------------------------------------------------------- The logo

/** The wordmark of the social preview, as shapes: the elephant, then its letters. */
const logo = (() => {
  const svg = new DOMParser().parseFromString(wordmark, "image/svg+xml")
  const shapes = [...svg.querySelectorAll("path")].map((path) => {
    const own = (name) => path.closest(`[${name}]`)?.getAttribute(name)
    return {
      path: new Path2D(path.getAttribute("d")),
      fill: own("fill"),
      stroke: own("stroke"),
      line: Number(own("stroke-width")),
      x: Number(path.getAttribute("transform")?.match(/[\d.]+/)?.[0] ?? 0),
    }
  })
  const [leftEar, rightEar, head, prompt, cursor, ...letters] = shapes
  return { leftEar, rightEar, head, prompt, cursor, letters }
})()

/** The social preview is 1280x640: here it is twice as large, in the middle of the picture. */
const preview = { size: 2000 / 540, left: 280, top: 80 + 2 * 155.7, text: 80 + 2 * 463.1 }

/** Draws a shape of the logo. `grow` is its size, from the point `from` of the logo. */
function drawShape(shape, { alpha = 1, x = 0, y = 0, from = [0, 0], grow = [1, 1] }) {
  if (alpha <= 0) {
    return
  }
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.translate(preview.left, preview.top)
  ctx.scale(preview.size, preview.size)
  ctx.translate(shape.x + x + from[0], y + from[1])
  ctx.scale(...grow)
  ctx.translate(-from[0], -from[1])
  if (shape.fill !== "none") {
    ctx.fillStyle = shape.fill
    ctx.fill(shape.path)
  } else {
    ctx.strokeStyle = shape.stroke
    ctx.lineWidth = shape.line
    ctx.lineCap = "round"
    ctx.lineJoin = "round"
    ctx.stroke(shape.path)
  }
  ctx.restore()
}

/** A prompt is left of the program. The elephant grows around it, and makes room for its name. */
function drawLogo(time) {
  const at = time - endCard
  const leaving = between(at, 0, 1)
  paper(card)
  if (leaving < 1) {
    // The two backgrounds are not the same dark: one becomes the other under the program.
    const before = themeOf(screenOf(endCard - 0.001))
    ctx.globalAlpha = 1 - gentle(leaving)
    paper(before)
    const program = onLayer(() => {
      ctx.clearRect(0, 0, width, height)
      drawProgram(endCard - 0.001, before)
      ctx.globalAlpha = 1 - between(leaving, 0, 0.4)
      drawFoot(endCard - 0.001, before)
    })
    const size = mix(1, 0.9, gentle(leaving))
    ctx.globalAlpha = 1 - gentle(leaving)
    ctx.translate(width / 2, height / 2)
    ctx.scale(size, size)
    ctx.drawImage(program, -width / 2, -height / 2)
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalAlpha = 1
  }
  // The elephant is in the middle at first: it is 64 wide from its side to its middle.
  const x = (540 / 2 - 64) * (1 - smooth(between(at, 2, 2.9)))
  const head = settle(between(at, 1.35, 1.95))
  const ears = settle(between(at, 1.6, 2.2))
  const ear = { x, alpha: between(at, 1.6, 1.75) }
  drawShape(logo.leftEar, { ...ear, from: [50, 50], grow: [mix(0.3, 1, ears), mix(0.8, 1, ears)] })
  drawShape(logo.rightEar, { ...ear, from: [78, 50], grow: [mix(0.3, 1, ears), mix(0.8, 1, ears)] })
  const size = mix(0.72, 1, head)
  drawShape(logo.head, { x, alpha: between(at, 1.35, 1.6), from: [64, 49], grow: [size, size] })
  drawShape(logo.prompt, { x, alpha: settle(between(at, 0.7, 1)) })
  // The cursor of the prompt blinks: once alone, and once when all is there.
  const isOff = (at > 1.12 && at < 1.3) || (at > 4.25 && at < 4.55)
  drawShape(logo.cursor, { x, alpha: isOff ? 0 : settle(between(at, 0.8, 1)) })
  for (const [index, letter] of logo.letters.entries()) {
    const shown = settle(between(at, 2.62 + index * 0.06, 3.12 + index * 0.06))
    drawShape(letter, { alpha: shown, x: -14 * (1 - shown) })
  }
  // The line of text is uncovered from left to right.
  const [start, end] = [500, 2060]
  const edge = mix(start - 160, end, gentle(between(at, 3.2, 4.1)))
  const cover = ctx.createLinearGradient(edge, 0, edge + 160, 0)
  cover.addColorStop(0, card.ink)
  cover.addColorStop(1, `${card.ink}00`)
  ctx.fillStyle = cover
  ctx.font = '68px Menlo, "JetBrains Mono"'
  ctx.textAlign = "center"
  ctx.textBaseline = "middle"
  ctx.fillText("A PostgreSQL client for the terminal", width / 2, preview.text)
  ctx.globalAlpha = 1
}

// ---------------------------------------------------------------- One picture

function renderAt(time) {
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = 1
  if (time < assembly.landed) {
    paper(oneLight)
    drawSheets(time)
  } else if (time < assembly.handedOver) {
    drawHandOver(time)
  } else if (time < endCard) {
    drawApp(time)
  } else {
    drawLogo(time)
  }
}

/**
 * Compares the frames of the drawing with those of the program at the hand-over: gives the number
 * of pixels of the drawing, and how many of them the program leaves empty.
 */
function compareFrames() {
  const inked = (draw) => {
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    paper(oneLight)
    draw()
    const { data } = ctx.getImageData(0, 0, width, stage.height)
    return (index) => 250 - data[index * 4]
  }
  const drawing = inked(() => drawSheets(assembly.landed, true))
  const strokes = []
  for (let index = 0; index < width * stage.height; index += 1) {
    if (drawing(index) > 60) {
      strokes.push(index)
    }
  }
  const program = inked(() => drawApp(assembly.landed))
  return { drawn: strokes.length, missed: strokes.filter((index) => program(index) < 10).length }
}

window.renderAt = renderAt
window.compareFrames = compareFrames
window.duration = duration

if (location.search.includes("play")) {
  document.body.className = "player"
  const slider = document.createElement("input")
  Object.assign(slider, { type: "range", min: 0, max: duration, step: 1 / 60, value: 0 })
  document.body.append(slider)
  let [playing, last] = [true, performance.now()]
  slider.addEventListener("input", () => {
    playing = false
  })
  document.addEventListener("keydown", ({ key }) => {
    playing = key === " " ? !playing : playing
  })
  const tick = (now) => {
    slider.value = playing ? (Number(slider.value) + (now - last) / 1000) % duration : slider.value
    last = now
    renderAt(Number(slider.value))
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}
