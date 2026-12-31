// Draws a screen of the recording. Lines, blocks and dots are drawn as shapes, so that they join
// from cell to cell at every zoom. The rest is text, set again at the size of each picture.
import { cell, line, middle } from "../cells.js"

const family = '"JetBrains Mono"'

/** One Dark, for the 16 colours of the palette and the default ones. */
const palette = [
  ...["#282c34", "#e06c75", "#98c379", "#e5c07b", "#61afef", "#c678dd", "#56b6c2", "#abb2bf"],
  ...["#5c6370", "#e06c75", "#98c379", "#e5c07b", "#61afef", "#c678dd", "#56b6c2", "#ffffff"],
]

const paintOf = (paint, fallback) =>
  paint === null ? fallback : typeof paint === "number" ? (palette[paint] ?? fallback) : paint

/** The arms of the box-drawing characters: right, down, left, up. 1 is light and 2 is heavy. */
const arms = {
  "─": [1, 0, 1, 0],
  "│": [0, 1, 0, 1],
  "┬": [1, 1, 1, 0],
  "┴": [1, 0, 1, 1],
  "┼": [1, 1, 1, 1],
  "├": [1, 1, 0, 1],
  "┤": [0, 1, 1, 1],
  "└": [1, 0, 0, 1],
  "┘": [0, 0, 1, 1],
  "┌": [1, 1, 0, 0],
  "┐": [0, 1, 1, 0],
  "━": [2, 0, 2, 0],
  "┃": [0, 2, 0, 2],
  "┏": [2, 2, 0, 0],
  "┓": [0, 2, 2, 0],
  "┗": [2, 0, 0, 2],
  "┛": [0, 0, 2, 2],
}
/** The two arms that a rounded corner joins: across, then along. */
const corners = { "╭": [1, 1], "╮": [-1, 1], "╰": [1, -1], "╯": [-1, -1] }
/** The dots of a braille character, bit by bit: column, then row. */
const dots = [
  ...[
    [0, 0],
    [0, 1],
    [0, 2],
    [1, 0],
  ],
  ...[
    [1, 1],
    [1, 2],
    [0, 3],
    [1, 3],
  ],
]

/**
 * The nearest whole pixel. Two cells that touch compute their edge in two ways: the small number
 * makes both go to the same side when it is half a pixel, or a line would be seen between them.
 */
const pixel = (value) => Math.round(value + 1e-6)

function drawBlock(ctx, code, x, y, w, h) {
  const fill = (fromX, fromY, toX, toY) => {
    const [left, top] = [pixel(x + w * fromX), pixel(y + h * fromY)]
    ctx.fillRect(left, top, pixel(x + w * toX) - left, pixel(y + h * toY) - top)
  }
  if (code === 0x2580) {
    fill(0, 0, 1, 0.5)
  } else if (code <= 0x2588) {
    fill(0, 1 - (code - 0x2580) / 8, 1, 1)
  } else if (code <= 0x258f) {
    fill(0, 0, (0x2590 - code) / 8, 1)
  } else if (code === 0x2590) {
    fill(0.5, 0, 1, 1)
  } else if (code <= 0x2593) {
    const { globalAlpha } = ctx
    ctx.globalAlpha = globalAlpha * ((code - 0x2590) / 4)
    fill(0, 0, 1, 1)
    ctx.globalAlpha = globalAlpha
  } else if (code === 0x2594) {
    fill(0, 0, 1, 1 / 8)
  } else {
    fill(7 / 8, 0, 1, 1)
  }
}

function drawLines(ctx, text, x, y, w, h, zoom) {
  const [cx, cy] = [x + middle.x * zoom, y + middle.y * zoom]
  const corner = corners[text]
  if (corner !== undefined) {
    const [across, along] = corner
    const r = middle.radius * zoom
    ctx.lineWidth = line * zoom
    ctx.beginPath()
    ctx.moveTo(cx, along > 0 ? y + h : y)
    ctx.lineTo(cx, cy + along * r)
    ctx.arcTo(cx, cy, cx + across * r, cy, r)
    ctx.lineTo(across > 0 ? x + w : x, cy)
    ctx.stroke()
    return
  }
  const [right, down, left, up] = arms[text]
  const thick = Math.max(right, down, left, up)
  const half = (line * zoom * thick) / 2
  if (right || left) {
    const from = left ? x : cx - half
    ctx.fillRect(from, cy - half, (right ? x + w : cx + half) - from, 2 * half)
  }
  if (up || down) {
    const from = up ? y : cy - half
    ctx.fillRect(cx - half, from, 2 * half, (down ? y + h : cy + half) - from)
  }
}

/**
 * Draws a screen with its first cell at `x` and `y`.
 * @param size how large a cell is, compared with that of the program at rest
 */
export function drawScreen(ctx, recording, screen, { x, y, size, foreground, background }) {
  const [w, h] = [cell.width * size, cell.height * size]
  const { styles, rows } = recording
  ctx.save()
  ctx.textAlign = "center"
  ctx.textBaseline = "alphabetic"
  const baseline = h * 0.7
  for (const [row, id] of screen.rows.entries()) {
    const top = y + row * h
    if (top > ctx.canvas.height || top + h < 0) {
      continue
    }
    for (const [column, , width, style] of rows[id]) {
      const [fg, bg, flags] = styles[style]
      const paint = flags.includes("v") ? paintOf(fg, foreground) : paintOf(bg, background)
      if (paint !== background) {
        ctx.fillStyle = paint
        const [left, up] = [pixel(x + column * w), pixel(top)]
        ctx.fillRect(left, up, pixel(x + (column + width) * w) - left, pixel(top + h) - up)
      }
    }
    for (const [column, text, width, style] of rows[id]) {
      if (text.trim() === "") {
        continue
      }
      const [fg, bg, flags] = styles[style]
      const paint = flags.includes("v") ? paintOf(bg, background) : paintOf(fg, foreground)
      const left = x + column * w
      const code = text.codePointAt(0)
      ctx.fillStyle = paint
      ctx.strokeStyle = paint
      if (code >= 0x2580 && code <= 0x2595) {
        drawBlock(ctx, code, left, top, w, h)
      } else if (text in arms || text in corners) {
        drawLines(ctx, text, left, top, w, h, size)
      } else if (code > 0x2800 && code <= 0x28ff) {
        for (const [bit, [across, down]] of dots.entries()) {
          if (((code - 0x2800) >> bit) & 1) {
            ctx.beginPath()
            const [dotX, dotY] = [
              left + w * (0.27 + across * 0.46),
              top + h * (0.125 + down * 0.25),
            ]
            ctx.arc(dotX, dotY, 2 * size, 0, 7)
            ctx.fill()
          }
        }
      } else {
        const weight = flags.includes("b") ? 700 : 400
        ctx.font = `${flags.includes("i") ? "italic " : ""}${weight} ${28 * size}px ${family}, "Hiragino Sans", "Noto Sans CJK SC", Menlo, monospace`
        ctx.globalAlpha = flags.includes("d") ? 0.6 : 1
        ctx.fillText(text, left + (w * width) / 2, top + baseline)
        ctx.globalAlpha = 1
      }
      if (flags.includes("u")) {
        ctx.fillRect(left, top + h * 0.82, w * width, line * size)
      }
    }
  }
  if (screen.cursor !== null) {
    const [column, row, shape] = screen.cursor
    ctx.fillStyle = foreground
    const [left, top] = [x + column * w, y + row * h]
    if (shape === 3 || shape === 4) {
      ctx.fillRect(left, top + h - 4 * size, w, 4 * size)
    } else {
      ctx.fillRect(left, top + 2 * size, 3 * size, h - 4 * size)
    }
  }
  ctx.restore()
}

/** The last screen written before a time. */
export function screenAt(recording, seconds) {
  const { screens } = recording
  let [low, high] = [0, screens.length - 1]
  while (low < high) {
    const half = (low + high + 1) >> 1
    if (screens[half].at <= seconds) {
      low = half
    } else {
      high = half - 1
    }
  }
  return screens[low]
}
