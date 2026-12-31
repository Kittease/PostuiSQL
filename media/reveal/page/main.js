// The whole video in one function of the time: `renderAt(seconds)` draws a picture, and nothing
// here reads a clock. Opened with `?play`, the page is a player to look at it.
import { cell, line, middle, origin, stage } from "../cells.js"
import { drawnOf, penAt, readDrawing } from "./pen.js"
import { drawScreen, screenAt } from "./terminal.js"
import { app, assembly, duration, endCard, sheets, travel } from "./timeline.js"

const canvas = document.querySelector("canvas")
const { width, height } = canvas
const picture = canvas.getContext("2d")
/** What is drawn on: the picture, or a layer that is put on it afterwards. */
let ctx = picture
const layer = new OffscreenCanvas(width, height).getContext("2d")

/** The sheets are on the paper of One Light. */
const oneLight = { paper: "#fafafa", ink: "#383a42" }
/** The colours of the built-in themes of the program, for what is around it. */
const light = { paper: "#fbfcfe", ink: "#2a2f3f", border: "#c0c6d8", accent: "#1f63c4" }
const dark = { paper: "#10121a", ink: "#c5c9d6", border: "#343950", accent: "#5b9cf5" }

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

/** How deep each sheet floats, and how it is turned, in degrees. */
const poses = [
  { depth: -360, across: 9, along: -6 },
  { depth: 260, across: -8, along: 5 },
  { depth: -90, across: 7, along: 7 },
  { depth: 260, across: -9, along: -5 },
  { depth: 340, across: -6, along: -8 },
  { depth: -40, across: 6, along: 5 },
]
/** How much further apart the sheets are than the panels. */
const apart = { x: 1.42, y: 1.5 }

const placed = drawings.map((drawing, index) => {
  const [column, row, columns, rows] = drawing.cells
  const at = {
    x: origin.x + column * cell.width + middle.x - center.x,
    y: origin.y + row * cell.height + middle.y - center.y,
  }
  const size = { x: (columns - 1) * cell.width, y: (rows - 1) * cell.height }
  return {
    ...{ drawing, at, size, pose: poses[index], timing: sheets[index] },
    middle: { x: at.x + size.x / 2, y: at.y + size.y / 2 },
  }
})

/** The place of the camera when it looks at a sheet: the panel fills most of the picture. */
const views = placed.map(({ size, middle: { x, y }, pose }) => {
  const zoom = Math.min(1700 / size.x, 1000 / size.y)
  return {
    x: x * apart.x,
    // The program is a little above the middle of the picture, and a sheet that is alone is not.
    y: y * apart.y - (height / 2 - center.y) / zoom,
    z: pose.depth,
    back: eye / zoom - eye,
    across: -pose.across * 0.8,
    along: -pose.along * 0.8,
  }
})
const farView = { x: -60, y: -40, z: 0, back: 1650, across: 20, along: -12 }
const faceView = { x: 0, y: 0, z: 0, back: 0, across: 0, along: 0 }

function mixView(from, to, share) {
  const view = {}
  for (const key of Object.keys(faceView)) {
    view[key] = mix(from[key], to[key], share)
  }
  // The distance is mixed as a zoom, so that it looks steady.
  view.back = (eye + from.back) ** (1 - share) * (eye + to.back) ** share - eye
  return view
}

function cameraAt(time) {
  if (time >= assembly.together) {
    const share = smooth(between(time, assembly.together, assembly.landed))
    return mixView(farView, faceView, share)
  }
  if (time >= assembly.back) {
    const share = smooth(between(time, assembly.back, assembly.together + 0.1))
    return mixView(views.at(-1), farView, share)
  }
  let view = views[0]
  for (const [index, sheet] of sheets.entries()) {
    if (index > 0) {
      view = mixView(view, views[index], smooth(between(time, sheet.from - travel, sheet.from)))
    }
  }
  return view
}

/** Gives the place on the picture of a point of a sheet, in pixels from the corner of its panel. */
function projection(sheet, camera, spread) {
  const radians = (degrees) => (degrees * Math.PI) / 180
  const [a, b] = [radians(sheet.pose.across * spread), radians(sheet.pose.along * spread)]
  const [c, d] = [radians(camera.across), radians(camera.along)]
  const turn = (x, y, z, across, along) => {
    const x1 = x * Math.cos(across) + z * Math.sin(across)
    const z1 = z * Math.cos(across) - x * Math.sin(across)
    return [
      x1,
      y * Math.cos(along) - z1 * Math.sin(along),
      y * Math.sin(along) + z1 * Math.cos(along),
    ]
  }
  const { middle: own, at } = sheet
  return (px, py) => {
    const [x, y, z] = turn(at.x + px - own.x, at.y + py - own.y, 0, a, b)
    const [vx, vy, vz] = turn(
      x + own.x * mix(1, apart.x, spread) - camera.x,
      y + own.y * mix(1, apart.y, spread) - camera.y,
      z + sheet.pose.depth * spread - camera.z,
      c,
      d,
    )
    const scale = eye / Math.max(200, eye + camera.back - vz)
    return [center.x + vx * scale, center.y + vy * scale]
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
function drawPen(place, [x, y], bounds) {
  ctx.globalAlpha = 0.14
  strokeAll(
    [
      [x, bounds.top],
      [x, y - 9],
    ],
    place,
  )
  ctx.stroke()
  strokeAll(
    [
      [x, y + 9],
      [x, bounds.bottom],
    ],
    place,
  )
  ctx.stroke()
  ctx.globalAlpha = 1
  const [px, py] = place(x, y)
  ctx.beginPath()
  ctx.arc(px, py, 13, 0, 7)
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(px, py, 4, 0, 7)
  ctx.fill()
}

/** How much of a sheet is seen: each one is alone while it is drawn, then all come back. */
function presence(index, time) {
  const next = sheets[index + 1]
  if (next === undefined) {
    return 1
  }
  const gone = between(time, next.from - travel * 0.9, next.from - travel * 0.35)
  return Math.max(1 - gone, between(time, assembly.back + 0.15, assembly.together - 0.1))
}

function drawSheets(time, framesOnly = false) {
  const camera = cameraAt(time)
  ctx.strokeStyle = oneLight.ink
  ctx.fillStyle = oneLight.ink
  ctx.lineCap = "butt"
  ctx.lineJoin = "round"
  ctx.lineWidth = mix(3.5, line, between(time, assembly.together, assembly.landed))
  // The far sheets first.
  const order = placed.map((_, index) => index).sort((a, b) => poses[a].depth - poses[b].depth)
  for (const index of order) {
    const { drawing, timing } = placed[index]
    const seen = presence(index, time)
    if (time < timing.from || seen <= 0) {
      continue
    }
    // The near sheets leave a little after the far ones: it is what makes the depth felt.
    const late = ((poses[index].depth + 360) / 840) * 0.22
    const spread =
      1 - smooth(between(time, assembly.together + late, assembly.landed - 0.22 + late))
    const project = projection(placed[index], camera, spread)
    const place = (x, y) =>
      project((x - drawing.left) / drawing.scale, (y - drawing.top) / drawing.scale)
    const pen = drawing.length * gentle(between(time, timing.from, timing.to))
    for (const mark of drawing.marks) {
      if (mark.start > pen) {
        break
      }
      if (framesOnly && mark.part !== "frame") {
        continue
      }
      ctx.globalAlpha = mark.opacity * seen
      strokeAll(drawnOf(mark, pen), place)
      ctx.stroke()
      if (mark.filled && pen >= mark.start + mark.length) {
        ctx.fill()
      }
    }
    if (time < timing.to) {
      drawPen(place, penAt(drawing, pen), { top: -400, bottom: 840 })
    }
  }
  ctx.globalAlpha = 1
}

// ---------------------------------------------------------------- The program

const clipAt = (time) => app.findLast((clip) => clip.from <= time) ?? app[0]
const recordedAt = (clip, time) => recording.marks[clip.mark] + clip.in + (time - clip.from)

/** The first moment, in the video, when the program is dark: every cell has its background. */
const darkFrom = (() => {
  const clip = app.at(-1)
  const isDark = ({ rows }) => recording.styles[recording.rows[rows[0]][0][3]][1] === dark.paper
  const screen = recording.screens.find(isDark)
  return clip.from + screen.at - recordedAt(clip, clip.from)
})()

/** Where the camera looks in the program: it takes 0.7 s to go from one place to the next. */
function lookAt(time) {
  let look = app[0].look
  for (const clip of app) {
    if (clip.look !== undefined && clip.from <= time) {
      const share = smooth(between(time, clip.from, clip.from + 0.7))
      const from = look
      look = {}
      for (const key of ["column", "row", "zoom"]) {
        look[key] = mix(from[key], clip.look[key], share)
      }
    }
  }
  return look
}

function drawProgram(time, theme) {
  const { column, row, zoom } = lookAt(time)
  // At rest the first cell is at `origin`. Zoomed, the cell that is looked at is in the middle.
  const share = clamp((zoom - 1) / 0.3)
  drawScreen(ctx, recording, screenAt(recording, recordedAt(clipAt(time), time)), {
    x: mix(origin.x, stage.width / 2 - column * cell.width * zoom, share),
    y: mix(origin.y, stage.height / 2 - row * cell.height * zoom, share),
    size: zoom,
    foreground: theme.ink,
    background: theme.paper,
  })
}

/** The caption, and the keys pressed since it is there, the last one on the right. */
function drawCaption(time, theme) {
  const clip = clipAt(time)
  ctx.fillStyle = theme.paper
  ctx.fillRect(0, stage.height, width, height - stage.height)
  const zoomed = clamp((lookAt(time).zoom - 1) / 0.2)
  ctx.globalAlpha = zoomed
  ctx.fillStyle = theme.border
  ctx.fillRect(0, stage.height, width, 2)
  if (clip.caption === undefined) {
    ctx.globalAlpha = 1
    return
  }
  const shown = settle(between(time, clip.from, clip.from + 0.35))
  const y = 1392
  ctx.globalAlpha = shown
  ctx.fillStyle = theme.ink
  ctx.font = '48px "Cal Sans"'
  ctx.textAlign = "left"
  ctx.textBaseline = "alphabetic"
  ctx.fillText(clip.caption, origin.x + mix(-18, 0, shown), y)

  const from = recordedAt(clip, clip.from)
  const keys = recording.keys
    .filter(([at]) => at >= from && at <= recordedAt(clip, time))
    .map(([at, key]) => ({ key, at: clip.from + at - from }))
  ctx.font = '32px "JetBrains Mono"'
  ctx.textAlign = "center"
  ctx.lineWidth = 2
  let right = origin.x + recording.columns * cell.width
  for (const { key, at } of keys.toReversed()) {
    const born = settle(between(time, at, at + 0.12))
    const wide = Math.max(58, ctx.measureText(key).width + 34)
    const fresh = 1 - between(time, at + 0.25, at + 0.7)
    ctx.globalAlpha = born ** 4 * mix(0.55, 1, fresh)
    ctx.strokeStyle = fresh > 0 ? theme.accent : theme.ink
    ctx.fillStyle = ctx.strokeStyle
    ctx.beginPath()
    ctx.roundRect(right - wide, y - 43, wide, 58, 10)
    ctx.stroke()
    ctx.fillText(key, right - wide / 2, y - 3)
    right -= (wide + 14) * born
  }
  ctx.globalAlpha = 1
}

function paper(theme) {
  ctx.fillStyle = theme.paper
  ctx.fillRect(0, 0, width, height)
}

/** The program at a time, in the colours it has then. */
function drawMoment(time) {
  const theme = time < darkFrom ? light : dark
  paper(theme)
  drawProgram(time, theme)
  drawCaption(time, theme)
}

function drawApp(time) {
  // The new colours spread from the command that was typed, over the last picture in the old ones.
  const spread = between(time, darkFrom, darkFrom + 0.7)
  if (spread <= 0 || spread >= 1) {
    drawMoment(time)
    return
  }
  drawMoment(darkFrom - 0.001)
  const from = { x: origin.x + 6 * cell.width, y: origin.y + 35.5 * cell.height }
  ctx.save()
  ctx.beginPath()
  ctx.arc(from.x, from.y, Math.hypot(width, height) * gentle(spread), 0, 7)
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
  paper(dark)
  const leaving = between(at, 0, 1)
  if (leaving < 1) {
    const program = onLayer(() => drawApp(endCard - 0.001))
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
  const isOff = (at > 1.12 && at < 1.3) || (at > 4 && at < 4.3)
  drawShape(logo.cursor, { x, alpha: isOff ? 0 : settle(between(at, 0.8, 1)) })
  for (const [index, letter] of logo.letters.entries()) {
    const shown = settle(between(at, 2.62 + index * 0.06, 3.12 + index * 0.06))
    drawShape(letter, { alpha: shown, x: -14 * (1 - shown) })
  }
  ctx.globalAlpha = gentle(between(at, 3.2, 3.7))
  ctx.fillStyle = dark.ink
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
