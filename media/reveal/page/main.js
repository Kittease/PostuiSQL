// The whole video in one function of the time: `renderAt(seconds)` draws a picture, and nothing
// here reads a clock. Opened with `?play`, the page is a player to look at it.
import { cell, line, middle, origin, stage } from "../cells.js"
import { drawnOf, penAt, readDrawing } from "./pen.js"
import { drawScreen, screenAt } from "./terminal.js"
import { app, assembly, duration, endCard, sheets } from "./timeline.js"

const canvas = document.querySelector("canvas")
const ctx = canvas.getContext("2d")
const { width, height } = canvas

const light = { paper: "#fafafa", ink: "#383a42", border: "#c8c9cc", accent: "#4078f2" }
const dark = { paper: "#282c34", ink: "#abb2bf", border: "#4b5263", accent: "#61afef" }

const clamp = (value) => Math.max(0, Math.min(1, value))
const mix = (from, to, share) => from + (to - from) * share
/** How far a time is between two others, from 0 to 1. */
const between = (time, from, to) => clamp((time - from) / (to - from))
const smooth = (x) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2)
const settle = (x) => 1 - (1 - x) ** 3
const gentle = (x) => -(Math.cos(Math.PI * x) - 1) / 2

const json = async (url) => (await fetch(url)).json()
const [drawings, logo, recordings] = await Promise.all([
  Promise.all(sheets.map(({ file }) => readDrawing(`/drawings/${file}.svg`))),
  readDrawing("/logo.svg"),
  Promise.all([json("/out/app.json"), json("/out/shell.json")]).then(([program, shell]) => ({
    app: program,
    shell,
  })),
  document.fonts.load('28px "JetBrains Mono"', "a●◻"),
  document.fonts.load('700 28px "JetBrains Mono"'),
  document.fonts.load('italic 28px "JetBrains Mono"'),
  document.fonts.load('28px "Cal Sans"'),
])

// ---------------------------------------------------------------- The sheets, and the camera

/** The middle of the program in the picture: the camera turns around it. */
const center = {
  x: origin.x + (recordings.app.columns * cell.width) / 2,
  y: origin.y + (recordings.app.height * cell.height) / 2,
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
  { depth: -300, across: 6, along: 5 },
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
    ...{ drawing, at, pose: poses[index], timing: sheets[index] },
    middle: { x: at.x + size.x / 2, y: at.y + size.y / 2 },
  }
})

/** The place of the camera when it looks at a sheet that is drawn. */
const views = placed.map(({ drawing, middle: { x, y }, pose }) => {
  // 440 units of the sheet take most of the height, whatever the size of its panel.
  const zoom = 3.05 * drawing.scale
  return {
    x: x * apart.x,
    y: y * apart.y,
    z: pose.depth,
    back: eye / zoom - eye,
    across: -pose.across * 0.55,
    along: -pose.along * 0.55,
  }
})
const farView = { x: -120, y: -30, z: 0, back: 1800, across: 24, along: -14 }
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
      const leaves = sheets[index - 1].to - 0.05
      view = mixView(view, views[index], smooth(between(time, leaves, sheet.from + 0.12)))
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

/** When the lines of text of a sheet give way to the program, which has written the same rows. */
const leaves = sheets.map((_, index) => {
  const { landed } = assembly
  // The rows of the table are read last: their lines wait for them.
  return index === 5 ? [landed + 0.3, landed + 0.95] : [landed, landed + 0.13]
})

function drawSheets(time, framesOnly = false) {
  const camera = cameraAt(time)
  ctx.strokeStyle = light.ink
  ctx.fillStyle = light.ink
  ctx.lineCap = "butt"
  ctx.lineJoin = "round"
  ctx.lineWidth = mix(3, line, between(time, assembly.together, assembly.landed))
  const notes = 1 - between(time, assembly.together, assembly.together + 0.55)
  const frames = 1 - between(time, assembly.landed, assembly.handedOver)
  // The far sheets first.
  const order = placed.map((_, index) => index).sort((a, b) => poses[a].depth - poses[b].depth)
  for (const index of order) {
    const sheet = placed[index]
    const { drawing, timing } = sheet
    if (time < timing.from) {
      continue
    }
    // The near sheets leave a little after the far ones: it is what makes the depth felt.
    const late = ((poses[index].depth + 360) / 840) * 0.22
    const spread =
      1 - smooth(between(time, assembly.together + late, assembly.landed - 0.22 + late))
    const project = projection(sheet, camera, spread)
    const place = (x, y) =>
      project((x - drawing.left) / drawing.scale, (y - drawing.top) / drawing.scale)
    const share = between(time, timing.from, timing.to)
    const pen = drawing.length * mix(share, gentle(share), 0.6)
    const texts = 1 - between(time, ...leaves[index])
    const titles = 1 - between(time, ...leaves[0])
    const second = drawing.top + 1.5 * cell.height * drawing.scale
    for (const mark of drawing.marks) {
      if (mark.start > pen) {
        break
      }
      const shown =
        mark.part === "note"
          ? notes
          : mark.part !== "text"
            ? frames
            : mark.points[0][1] < second
              ? titles
              : texts
      if (shown <= 0 || (framesOnly && mark.part !== "frame")) {
        continue
      }
      ctx.globalAlpha = mark.opacity * shown
      strokeAll(drawnOf(mark, pen), place)
      ctx.stroke()
      if (mark.fill === "currentColor" && pen >= mark.start + mark.length) {
        ctx.fill()
      }
    }
    // The names come with the end of the drawing.
    for (const label of drawing.labels) {
      ctx.globalAlpha = label.opacity * notes * between(share, 0.72, 0.95)
      if (ctx.globalAlpha === 0) {
        continue
      }
      const [x, y] = place(label.x, label.y)
      const [rightX, rightY] = place(label.x + 1, label.y)
      const [downX, downY] = place(label.x, label.y + 1)
      ctx.save()
      ctx.transform(rightX - x, rightY - y, downX - x, downY - y, x, y)
      ctx.font = `${label.size}px "Cal Sans"`
      ctx.textAlign = label.anchor === "middle" ? "center" : (label.anchor ?? "start")
      ctx.textBaseline = "alphabetic"
      ctx.fillText(label.text, 0, 0)
      ctx.restore()
    }
    if (time >= timing.from && time < timing.to) {
      drawPen(place, penAt(drawing, pen), { top: 14, bottom: 426 })
    }
  }
  ctx.globalAlpha = 1
}

// ---------------------------------------------------------------- The program

const clipAt = (time) => app.findLast((clip) => clip.from <= time) ?? app[0]
const recordedAt = (clip, time) =>
  recordings[clip.recording].marks[clip.mark] + clip.in + (time - clip.from) * clip.rate

/** Where the camera looks in the program: it takes 0.45 s to go from one place to the next. */
function lookAt(time) {
  let look = app[0].look
  for (const clip of app) {
    if (clip.look !== undefined && clip.from <= time) {
      const share = smooth(between(time, clip.from, clip.from + 0.45))
      const from = look
      look = {}
      for (const key of ["column", "row", "zoom"]) {
        look[key] = mix(from[key], clip.look[key], share)
      }
    }
  }
  return look
}

function drawProgram(clip, seconds, time, theme, shift = 0) {
  const recording = recordings[clip.recording]
  const screen = screenAt(recording, seconds)
  const colors = { foreground: theme.ink, background: theme.paper }
  if (clip.recording === "shell") {
    drawScreen(ctx, recording, screen, {
      x: origin.x + shift,
      y: 80,
      size: 2244 / 90 / cell.width,
      ...colors,
    })
    return
  }
  const { column, row, zoom } = lookAt(time)
  // At rest the first cell is at `origin`. Zoomed, the cell that is looked at is in the middle.
  const share = clamp((zoom - 1) / 0.28)
  const x = mix(origin.x, stage.width / 2 - column * cell.width * zoom, share)
  const y = mix(origin.y, stage.height / 2 - row * cell.height * zoom, share)
  drawScreen(ctx, recording, screen, { x: x + shift, y, size: zoom, ...colors })
}

/** The caption, and the keys pressed since it is there, the last one on the right. */
function drawCaption(time, theme) {
  const index = app.indexOf(clipAt(time))
  const start = app.slice(0, index + 1).findLast((clip) => clip.caption !== undefined)
  ctx.fillStyle = theme.paper
  ctx.fillRect(0, stage.height, width, height - stage.height)
  const zoomed = clamp((lookAt(time).zoom - 1) / 0.2)
  ctx.globalAlpha = zoomed
  ctx.fillStyle = theme.border
  ctx.fillRect(0, stage.height, width, 2)
  const shown = settle(between(time, start.from, start.from + 0.2))
  const y = 1392
  ctx.globalAlpha = shown
  ctx.fillStyle = theme.ink
  ctx.font = '48px "Cal Sans"'
  ctx.textAlign = "left"
  ctx.textBaseline = "alphabetic"
  ctx.fillText(start.caption, origin.x + mix(-18, 0, shown), y)

  const keys = []
  for (const clip of app.slice(app.indexOf(start), index + 1)) {
    const { keys: typed } = recordings[clip.recording]
    const from = recordedAt(clip, clip.from)
    const to = Math.min(recordedAt(clip, clip.to), recordedAt(clip, time))
    keys.push(
      ...typed
        .filter(([at]) => at >= from && at <= to)
        .map(([at, key]) => ({ key, at: clip.from + (at - from) / clip.rate })),
    )
  }
  ctx.font = '32px "JetBrains Mono"'
  ctx.textAlign = "center"
  ctx.lineWidth = 2
  let right = origin.x + recordings.app.columns * cell.width
  for (const { key, at } of keys.toReversed().slice(0, 7)) {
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

/** The rail of the plotter, which crosses the picture and uncovers what is behind it. */
function drawCarriage(x, theme) {
  ctx.fillStyle = theme.accent
  ctx.fillRect(x - 2, 0, 4, height)
  ctx.fillStyle = theme.paper
  ctx.beginPath()
  ctx.arc(x, height * 0.46, 15, 0, 7)
  ctx.fill()
  ctx.strokeStyle = theme.accent
  ctx.lineWidth = 4
  ctx.stroke()
}

/** Draws what is on one side of the rail only. */
function onSide(from, to, draw) {
  ctx.save()
  ctx.beginPath()
  ctx.rect(from, 0, to - from, height)
  ctx.clip()
  draw()
  ctx.restore()
}

function paper(theme) {
  ctx.fillStyle = theme.paper
  ctx.fillRect(0, 0, width, height)
}

function drawApp(time) {
  const clip = clipAt(time)
  const isDark = clip.recording === "shell" || clip.mark === "dark"
  const theme = isDark ? dark : light
  const before = app[app.indexOf(clip) - 1]
  const draw = () => {
    paper(theme)
    if (clip.slide !== undefined && time < clip.from + clip.slide) {
      const share = smooth(between(time, clip.from, clip.from + clip.slide))
      drawProgram(before, recordedAt(before, before.to), time, theme, -width * share)
      drawProgram(clip, recordedAt(clip, time), time, theme, width * (1 - share))
    } else {
      drawProgram(clip, recordedAt(clip, time), time, theme)
    }
    drawCaption(time, theme)
  }
  if (clip.carriage !== undefined && time < clip.from + clip.carriage) {
    const x = width * smooth(between(time, clip.from, clip.from + clip.carriage))
    onSide(x, width, () => {
      paper(light)
      drawProgram(before, recordedAt(before, before.to), time, light)
      drawCaption(clip.from - 0.001, light)
    })
    onSide(0, x, draw)
    drawCarriage(x, dark)
  } else {
    draw()
  }
}

// ---------------------------------------------------------------- The end card

function drawEndCard(time) {
  paper(light)
  const size = 4.1
  const [left, top] = [width / 2 - 64 * size, 232]
  const place = (x, y) => [left + x * size, top + y * size]
  const start = endCard + 0.18
  const share = between(time, start, start + 0.75)
  const pen = logo.length * gentle(share)
  const filled = between(time, start + 0.62, start + 0.95)
  ctx.lineJoin = "round"
  ctx.lineCap = "round"
  for (const mark of logo.marks) {
    if (mark.start > pen) {
      break
    }
    const isEye = mark.color === "none"
    strokeAll(drawnOf(mark, pen), place)
    if (!isEye) {
      ctx.globalAlpha = settle(filled)
      ctx.fillStyle = mark.fill ?? mark.color
      ctx.fill()
      ctx.globalAlpha = 1 - filled
    }
    ctx.strokeStyle = isEye && filled > 0 ? light.paper : light.ink
    ctx.lineWidth = isEye ? mix(3, 8 * size, settle(filled)) : 3
    // The `_` is the cursor of a prompt: it blinks once, and the elephant winks.
    const blinks = isEye && mark === logo.marks.at(-1) && time > endCard + 1.5
    if (!blinks || time > endCard + 1.78) {
      ctx.stroke()
    }
    ctx.globalAlpha = 1
  }
  if (share > 0 && share < 1) {
    ctx.strokeStyle = light.ink
    ctx.fillStyle = light.ink
    ctx.lineWidth = 3
    drawPen(place, penAt(logo, pen), { top: -40, bottom: 160 })
  }
  ctx.textBaseline = "alphabetic"
  ctx.textAlign = "center"
  const rise = (from) => settle(between(time, endCard + from, endCard + from + 0.35))
  const write = (text, y, font, color, from) => {
    ctx.globalAlpha = rise(from)
    ctx.font = font
    ctx.fillStyle = color
    ctx.fillText(text, width / 2, y + 22 * (1 - rise(from)))
  }
  write("PostuiSQL", 930, '700 124px "JetBrains Mono"', light.ink, 0.45)
  write("PostgreSQL in your terminal, with vim keys", 1012, '46px "Cal Sans"', "#696c77", 0.55)
  write("npm install -g postuisql", 1156, '48px "JetBrains Mono"', light.accent, 0.68)
  write("github.com/Kittease/PostuiSQL", 1234, '38px "JetBrains Mono"', "#696c77", 0.78)
  ctx.globalAlpha = 1
}

// ---------------------------------------------------------------- One picture

function renderAt(time) {
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = 1
  const sweep = between(time, endCard, endCard + 0.45)
  if (time < assembly.landed) {
    paper(light)
    drawSheets(time)
  } else if (time < endCard) {
    drawApp(time)
    const shown = between(time, assembly.landed + 0.06, assembly.handedOver - 0.1)
    if (shown < 1) {
      // The program comes from under the drawing, which has the same lines at the same places.
      ctx.globalAlpha = 1 - shown
      paper(light)
      ctx.globalAlpha = 1
    }
    if (time < Math.max(...leaves.map(([, end]) => end))) {
      drawSheets(time)
    }
  } else if (sweep < 1) {
    const x = width * (1 - smooth(sweep))
    onSide(0, x, () => drawApp(endCard - 0.001))
    onSide(x, width, () => drawEndCard(time))
    drawCarriage(x, light)
  } else {
    drawEndCard(time)
  }
}

/**
 * Compares the frames of the drawing with those of the program at the hand-over: gives the number
 * of pixels of the drawing, and how many of them the program leaves empty.
 */
function compareFrames() {
  const inked = (draw) => {
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    paper(light)
    draw()
    const { data } = ctx.getImageData(0, 0, width, stage.height)
    return (index) => 250 - data[index * 4]
  }
  const drawing = inked(() => drawSheets(assembly.landed + 0.131, true))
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
