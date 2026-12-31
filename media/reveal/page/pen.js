// Reads the drawings, and draws them as a pen would: mark after mark, at one speed.

/** How far apart the points of a curve are, in units of the drawing. */
const step = 0.6

/** The corners of a path made of straight lines only. */
function cornersOf(d) {
  const points = []
  let [x, y] = [0, 0]
  for (const [, command, list] of d.matchAll(/([a-z])([^a-z]*)/gi)) {
    const values = (list.match(/-?[\d.]+/g) ?? []).map(Number)
    const relative = command === command.toLowerCase()
    const kind = command.toUpperCase()
    if (kind === "Z") {
      points.push(points[0])
    }
    while (values.length > 0) {
      if (kind !== "V") {
        x = values.shift() + (relative ? x : 0)
      }
      if (kind !== "H") {
        y = values.shift() + (relative ? y : 0)
      }
      points.push([x, y])
    }
  }
  return points
}

const distance = ([ax, ay], [bx, by]) => Math.hypot(bx - ax, by - ay)

/** A stroke, with the length of its line up to each point. */
function strokeOf(points) {
  const lengths = [0]
  for (let index = 1; index < points.length; index += 1) {
    lengths.push(lengths[index - 1] + distance(points[index - 1], points[index]))
  }
  return { points, lengths, length: lengths.at(-1) }
}

/** The strokes of a path: it has one for each time that the pen comes down. */
function strokesOf(path) {
  return path
    .getAttribute("d")
    .split(/(?=M)/)
    .map((d) => {
      if (!/[aqtcs]/i.test(d)) {
        return strokeOf(cornersOf(d))
      }
      const part = path.cloneNode()
      part.setAttribute("d", d)
      path.parentNode.append(part)
      const length = part.getTotalLength()
      const count = Math.ceil(length / step)
      const points = Array.from({ length: count + 1 }, (_, index) => {
        const { x, y } = part.getPointAtLength((length * index) / count)
        return [x, y]
      })
      part.remove()
      return strokeOf(points)
    })
}

/** Cuts a stroke in dashes, as `stroke-dasharray` does. */
function dashed(stroke, pattern) {
  const [from] = stroke.points
  const to = stroke.points.at(-1)
  const at = (length) =>
    from.map((value, axis) => value + ((to[axis] - value) * length) / stroke.length)
  const dashes = []
  let [position, index] = [0, 0]
  while (position < stroke.length) {
    const end = Math.min(stroke.length, position + pattern[index % pattern.length])
    if (index % 2 === 0) {
      dashes.push(strokeOf([at(position), at(end)]))
    }
    position = end
    index += 1
  }
  return dashes
}

/** Reads a drawing. The marks are in the order of the file, each with when the pen starts it. */
export async function readDrawing(url) {
  const holder = document.createElement("div")
  holder.style.cssText = "position:absolute;visibility:hidden"
  holder.innerHTML = await (await fetch(url)).text()
  document.body.append(holder)
  const svg = holder.querySelector("svg")
  const marks = []
  let [time, last] = [0, null]
  for (const path of svg.querySelectorAll("path")) {
    const pattern = path.getAttribute("stroke-dasharray")?.split(" ").map(Number)
    for (const stroke of strokesOf(path)) {
      for (const piece of pattern === undefined ? [stroke] : dashed(stroke, pattern)) {
        // Between two marks the pen is up, and goes four times as fast.
        const [x, y] = piece.points[0]
        time += last === null ? 0 : Math.hypot(x - last[0], y - last[1]) / 4 + 3
        marks.push({
          ...piece,
          start: time,
          part: path.dataset.part,
          opacity: Number(path.getAttribute("opacity") ?? 1),
          fill: path.getAttribute("fill"),
          color: path.closest("g")?.getAttribute("fill"),
        })
        time += piece.length
        last = piece.points.at(-1)
      }
    }
  }
  const labels = [...svg.querySelectorAll("text")].map((text) => ({
    text: text.textContent,
    x: Number(text.getAttribute("x")),
    y: Number(text.getAttribute("y")),
    size: Number(text.getAttribute("font-size")),
    opacity: Number(text.getAttribute("opacity")),
    anchor: text.getAttribute("text-anchor"),
  }))
  const { cells, left, top, scale } = svg.dataset
  holder.remove()
  return {
    marks,
    labels,
    length: time,
    cells: cells?.split(" ").map(Number),
    left: Number(left),
    top: Number(top),
    scale: Number(scale),
  }
}

/** The points of a mark that the pen has drawn, and where the pen is. */
export function drawnOf(mark, time) {
  const drawn = Math.min(mark.length, time - mark.start)
  if (drawn >= mark.length) {
    return mark.points
  }
  const next = mark.lengths.findIndex((length) => length > drawn)
  const points = mark.points.slice(0, Math.max(1, next))
  const [from, to] = [mark.points[next - 1], mark.points[next]]
  if (from !== undefined && to !== undefined) {
    const share = (drawn - mark.lengths[next - 1]) / (mark.lengths[next] - mark.lengths[next - 1])
    points.push(from.map((value, axis) => value + (to[axis] - value) * share))
  }
  return points
}

/** Where the pen is, up or down, in units of the drawing. */
export function penAt(drawing, time) {
  const next = drawing.marks.findIndex((mark) => mark.start > time)
  const current = drawing.marks[next < 0 ? drawing.marks.length - 1 : Math.max(0, next - 1)]
  const end = current.start + current.length
  if (time <= end || next <= 0) {
    return drawnOf(current, Math.max(time, current.start)).at(-1)
  }
  const [from, to] = [current.points.at(-1), drawing.marks[next].points[0]]
  const share = (time - end) / (drawing.marks[next].start - end)
  return from.map((value, axis) => value + (to[axis] - value) * share)
}
