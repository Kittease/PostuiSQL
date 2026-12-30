// Draws lines between boxes on a grid of cells, with horizontal and vertical segments only.

/** A cell. */
export interface Point {
  readonly x: number
  readonly y: number
}

/** A box on the grid, border included. */
export interface Box extends Point {
  readonly columns: number
  readonly rows: number
}

/** Where a line meets a box: the cell outside its left or right border, on the row `y`. */
export interface Port {
  /** The index of the box. */
  readonly box: number
  readonly y: number
  readonly side: "left" | "right"
}

/** A line to draw. */
export interface Route {
  /** The side is a preference: the line leaves from the other one when it has to. */
  readonly from: Port
  readonly to: Port
}

// A direction is an index in these two; the opposite one is two further.
const stepX = [1, 0, -1, 0] as const
const stepY = [0, 1, 0, -1] as const
const right = 0
const left = 2

// The arms of a line in a cell are a set of bits, one per direction it touches.
const horizontal = 0b0101
const vertical = 0b1010

const stepCost = 2
const sharedStepCost = 1
const bendCost = 6
const crossingCost = 6
const besideBoxCost = 1
const otherSideCost = 40
/** For passing where another line has to leave its box or to reach its arrow. */
const neededCellCost = 12
/** How many times to start again with the lines that found no path first. */
const maxAttempts = 6

interface Passage {
  readonly route: number
  readonly arms: number
}

/**
 * Finds a path for each route, or null when there is none left, inside an area that starts at
 * 0, 0. The points of a path are its two ends and its corners, from `from` to `to`.
 *
 * - A path never enters a box, and arrives straight at its end, so that an arrow fits there.
 * - Routes that share an end may share cells: they are drawn as a line that branches.
 * - Others only meet where one crosses the other at a right angle.
 *
 * The shortest routes are drawn first. Each is the cheapest given those before it, for a price
 * that counts length, corners and crossings. When some find no path, all are drawn again with
 * those first, a few times at most, and the attempt that draws the most is kept.
 */
export function drawRoutes(
  area: { readonly columns: number; readonly rows: number },
  boxes: readonly Box[],
  routes: readonly Route[],
): (readonly Point[] | null)[] {
  const { columns, rows } = area
  const cellCount = columns * rows

  const blocked = new Uint8Array(cellCount)
  for (const box of boxes) {
    for (let y = box.y; y < box.y + box.rows; y++) {
      blocked.fill(1, y * columns + box.x, y * columns + box.x + box.columns)
    }
  }

  /** The cell of a port, or -1 when it is outside the area or in a box. */
  const cellOf = ({ box: index, y, side }: Port): number => {
    const box = boxes[index]
    if (box === undefined || y < 0 || y >= rows) {
      return -1
    }
    const x = side === "left" ? box.x - 1 : box.x + box.columns
    const cell = y * columns + x
    return x < 0 || x >= columns || blocked[cell] === 1 ? -1 : cell
  }
  const samePort = (a: Port, b: Port) => a.box === b.box && a.y === b.y
  const related = (a: Route, b: Route) => samePort(a.to, b.to) || samePort(a.from, b.from)

  // Where an arrow will be, nothing but the lines it ends may pass.
  const arrows = new Map<number, Port>()
  for (const { to } of routes) {
    const cell = cellOf(to)
    if (cell !== -1) {
      arrows.set(cell, to)
    }
  }

  // The cells that a port needs: the first of a line that leaves, the last before an arrow.
  const needed = new Map<number, Port[]>()
  const need = (cell: number, port: Port) => {
    const here = needed.get(cell)
    if (here === undefined) {
      needed.set(cell, [port])
    } else {
      here.push(port)
    }
  }
  for (const { from, to } of routes) {
    need(cellOf(from), from)
    const cell = cellOf(to)
    if (cell !== -1) {
      need(cell + (to.side === "left" ? -1 : 1), to)
    }
  }

  const passages = new Map<number, Passage[]>()

  /** What it costs `route` to pass through a cell with these arms, or -1 when it may not. */
  const costOf = (route: Route, cell: number, arms: number): number => {
    const arrow = arrows.get(cell)
    if (arrow !== undefined && (arms !== horizontal || !samePort(arrow, route.to))) {
      return -1
    }
    let shared = false
    let crossings = 0
    for (const passage of passages.get(cell) ?? []) {
      if (related(route, routes[passage.route] as Route)) {
        shared ||= passage.arms === arms
      } else if (
        (arms === horizontal && passage.arms === vertical) ||
        (arms === vertical && passage.arms === horizontal)
      ) {
        crossings++
      } else {
        return -1
      }
    }
    const ports = needed.get(cell)
    const isOwn = (port: Port) => samePort(port, route.from) || samePort(port, route.to)
    const x = cell % columns
    const beside =
      (arms === vertical &&
        ((x > 0 && blocked[cell - 1] === 1) || (x < columns - 1 && blocked[cell + 1] === 1))) ||
      (arms === horizontal &&
        ((cell >= columns && blocked[cell - columns] === 1) ||
          (cell + columns < cellCount && blocked[cell + columns] === 1)))
    return (
      (shared ? sharedStepCost : stepCost) +
      crossings * crossingCost +
      (arms === horizontal || arms === vertical ? 0 : bendCost) +
      (beside ? besideBoxCost : 0) +
      (ports === undefined || ports.some(isOwn) ? 0 : neededCellCost)
    )
  }

  // A state is a cell and the direction taken to enter it: cell * 4 + direction.
  const costs = new Int32Array(cellCount * 4)
  const previous = new Int32Array(cellCount * 4)

  /** The states of the cheapest path, from the first to the last. */
  const search = (route: Route): number[] | null => {
    const goalCell = cellOf(route.to)
    if (goalCell === -1) {
      return null
    }
    const goal = goalCell * 4 + (route.to.side === "left" ? right : left)
    costs.fill(-1)
    previous.fill(-1)
    // Prices are small integers, so a list of states per price does the work of a heap.
    const queue: number[][] = []
    let waiting = 0
    const reach = (state: number, cost: number, origin: number) => {
      const known = costs[state] as number
      if (known !== -1 && known <= cost) {
        return
      }
      costs[state] = cost
      previous[state] = origin
      while (queue.length <= cost) {
        queue.push([])
      }
      queue[cost]?.push(state)
      waiting++
    }
    for (const side of ["left", "right"] as const) {
      const cell = cellOf({ ...route.from, side })
      if (cell !== -1) {
        const direction = side === "left" ? left : right
        reach(cell * 4 + direction, side === route.from.side ? 0 : otherSideCost, -1)
      }
    }
    for (let cost = 0; waiting > 0; cost++) {
      const states = queue[cost] ?? []
      for (let index = 0; index < states.length; index++) {
        const state = states[index] as number
        waiting--
        if (costs[state] !== cost) {
          continue // Reached again since, for less.
        }
        const direction = state % 4
        const cell = (state - direction) / 4
        if (state === goal && costOf(route, cell, horizontal) !== -1) {
          const path = [state]
          for (let at = previous[state] as number; at !== -1; at = previous[at] as number) {
            path.push(at)
          }
          return path.reverse()
        }
        const x = cell % columns
        const y = (cell - x) / columns
        for (let next = 0; next < 4; next++) {
          const nextX = x + (stepX[next] as number)
          const nextY = y + (stepY[next] as number)
          const nextCell = nextY * columns + nextX
          const inside = nextX >= 0 && nextX < columns && nextY >= 0 && nextY < rows
          if (next === (direction + 2) % 4 || !inside || blocked[nextCell] === 1) {
            continue
          }
          const passing = costOf(route, cell, armsOf(direction, next))
          if (passing !== -1) {
            reach(nextCell * 4 + next, cost + passing, state)
          }
        }
      }
    }
    return null
  }

  const distance = ({ from, to }: Route) => {
    const [start, end] = [cellOf(from), cellOf(to)]
    return Math.abs((start % columns) - (end % columns)) + Math.abs(from.y - to.y)
  }
  /** Draws a route: takes its cells and returns its points, or null when there is no path. */
  const draw = (index: number): Point[] | null => {
    const states = search(routes[index] as Route)
    if (states === null) {
      return null
    }
    const points: Point[] = []
    states.forEach((state, at) => {
      const direction = state % 4
      const cell = (state - direction) / 4
      const next = states[at + 1]
      const leaving = next === undefined ? direction : next % 4
      const passage = { route: index, arms: armsOf(direction, leaving) }
      const here = passages.get(cell)
      if (here === undefined) {
        passages.set(cell, [passage])
      } else {
        here.push(passage)
      }
      if (at === 0 || next === undefined || leaving !== direction) {
        points.push({ x: cell % columns, y: Math.floor(cell / columns) })
      }
    })
    return points
  }

  let order = routes
    .map((route, index) => ({ index, length: distance(route) }))
    .sort((a, b) => a.length - b.length || a.index - b.index)
    .map(({ index }) => index)
  let best = routes.map((): readonly Point[] | null => null)
  let fewest = routes.length + 1
  for (let attempt = 0; attempt < maxAttempts && fewest > 0; attempt++) {
    passages.clear()
    const paths = routes.map((): readonly Point[] | null => null)
    const missing: number[] = []
    for (const index of order) {
      const path = draw(index)
      paths[index] = path
      if (path === null) {
        missing.push(index)
      }
    }
    if (missing.length < fewest) {
      best = paths
      fewest = missing.length
    }
    order = [...missing, ...order.filter((index) => !missing.includes(index))]
  }
  return best
}

/** The arms of a line that enters a cell in one direction and leaves it in another. */
function armsOf(entering: number, leaving: number): number {
  return (1 << ((entering + 2) % 4)) | (1 << leaving)
}
