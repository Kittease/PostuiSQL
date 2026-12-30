import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { type Box, drawRoutes, type Port, type Route } from "./routes.ts"

const area = { columns: 30, rows: 9 }
const box = (x: number, y: number, rows = 3): Box => ({ x, y, columns: 5, rows })
const port = (index: number, y: number, side: Port["side"]): Port => ({ box: index, y, side })

/** Each path as `x,y x,y ...`. */
function draw(boxes: readonly Box[], routes: readonly Route[], within = area) {
  return drawRoutes(within, boxes, routes).map(
    (path) => path?.map(({ x, y }) => `${x},${y}`).join(" ") ?? null,
  )
}

describe("drawRoutes", () => {
  test("draws a straight line between two ports of the same row", () => {
    const route = { from: port(1, 1, "left"), to: port(0, 1, "right") }
    assert.deepEqual(draw([box(0, 0), box(20, 0)], [route]), ["19,1 5,1"])
  })

  test("goes around a box in the way", () => {
    const boxes = [box(0, 0), box(20, 0), box(10, 0, 5)]
    const route = { from: port(1, 1, "left"), to: port(0, 1, "right") }
    const [path] = draw(boxes, [route])
    assert.match(path ?? "", /^19,1 .*,[5-8] .* 5,1$/)
  })

  test("lets routes to the same port share a line", () => {
    const boxes = [box(0, 0), box(20, 0), box(20, 4)]
    const routes = [
      { from: port(1, 1, "left"), to: port(0, 1, "right") },
      { from: port(2, 5, "left"), to: port(0, 1, "right") },
    ]
    const [straight, joining] = draw(boxes, routes)
    assert.equal(straight, "19,1 5,1")
    assert.match(joining ?? "", /^19,5 (\d+),5 \1,1 5,1$/)
  })

  test("leaves from the other side when the preferred one is closed", () => {
    // The first box is against the left edge of the area.
    const route = { from: port(0, 1, "left"), to: port(1, 1, "left") }
    assert.deepEqual(draw([box(0, 0), box(20, 0)], [route]), ["5,1 19,1"])
  })

  test("crosses the line of another route only at a right angle", () => {
    const boxes = [box(0, 0), box(0, 6), box(20, 0), box(20, 6)]
    const routes = [
      { from: port(2, 1, "left"), to: port(1, 7, "right") },
      { from: port(3, 7, "left"), to: port(0, 1, "right") },
    ]
    // They meet at 7,2 only, where the second goes left and the first goes down.
    assert.deepEqual(draw(boxes, routes), ["19,1 7,1 7,7 5,7", "19,7 8,7 8,2 6,2 6,1 5,1"])
  })

  test("is null for a route without a path, and still draws the others", () => {
    const wall = { x: 12, y: 0, columns: 2, rows: 9 }
    const routes = [
      { from: port(1, 1, "left"), to: port(0, 1, "right") },
      { from: port(1, 1, "left"), to: port(1, 1, "right") },
    ]
    const [none, around] = draw([box(0, 0), box(20, 0), wall], routes)
    assert.equal(none, null)
    assert.ok(around)
  })

  test("is null when a port is outside the area", () => {
    const route = { from: port(1, 1, "left"), to: port(0, 1, "left") }
    assert.deepEqual(draw([box(0, 0), box(20, 0)], [route]), [null])
  })
})
