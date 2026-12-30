import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { FakeClock } from "../../core/fakes/index.ts"
import { isCancelled } from "../../core/index.ts"
import { type BackgroundCount, countDelayMs, LoadedRows } from "./rows.ts"
import { SyntheticSource, valueAt } from "./testing.ts"

/** Rows over a source, with the errors that were reported and a way to wait for the answers. */
function open(
  rowCount: number,
  windowSize = 100,
  background?: BackgroundCount,
  source = new SyntheticSource(rowCount, 1),
) {
  const errors: string[] = []
  const running = new Set<Promise<void>>()
  const rows = new LoadedRows(
    source,
    (effect) => {
      const work = effect().catch((error: unknown) => {
        if (!isCancelled(error)) {
          errors.push(String(error))
        }
      })
      running.add(work)
      void work.then(() => running.delete(work))
    },
    windowSize,
    () => {},
    background,
  )
  const settle = async () => {
    while (running.size > 0) {
      await Promise.all(running)
    }
  }
  /** Shows rows as each frame does, until nothing more is requested. */
  const show = async (first: number, end: number) => {
    do {
      rows.show(first, end)
      await settle()
      rows.show(first, end)
    } while (running.size > 0)
  }
  return { source, rows, errors, settle, show }
}

describe("windows", () => {
  test("the rows in view are read first, then a page around them", async () => {
    const { source, rows, settle } = open(10_000)
    rows.show(480, 495)
    assert.deepEqual(source.offsets, [400])
    assert.equal(rows.at(480), undefined)
    await settle()
    assert.deepEqual(rows.at(480), [valueAt(480, 0)])
    rows.show(480, 495)
    assert.deepEqual(source.offsets, [400, 500])
    await settle()
    rows.show(480, 495)
    assert.deepEqual(source.offsets, [400, 500])
  })

  test("a window that is awaited is not requested again", () => {
    const { source, rows } = open(1000)
    source.pause()
    rows.show(0, 10)
    rows.show(1, 11)
    assert.deepEqual(source.offsets, [0])
  })

  test("a window scrolled past is cancelled, and can be read later", async () => {
    const { source, rows, errors, show } = open(10_000)
    source.pause()
    rows.show(0, 10)
    rows.show(5000, 5010)
    assert.deepEqual(source.cancelled, [0])
    rows.show(0, 10)
    source.resume()
    await show(0, 10)
    assert.deepEqual(rows.at(3), [valueAt(3, 0)])
    assert.deepEqual(errors, [])
  })

  test("the number of rows in memory is bounded, and those in view stay", async () => {
    const { source, rows, show } = open(100_000, 1000)
    for (let first = 0; first < 50_000; first += 1000) {
      await show(first, first + 40)
      assert.ok(rows.at(first) !== undefined)
    }
    let loaded = 0
    for (let index = 0; index < 60_000; index++) {
      loaded += rows.at(index) === undefined ? 0 : 1
    }
    assert.ok(loaded <= 10_000, String(loaded))
    const { length } = source.offsets
    await show(49_000, 49_040)
    assert.equal(source.offsets.length, length)
    await show(0, 40)
    assert.ok(rows.at(0) !== undefined)
  })

  test("a row is found in the windows that are loaded, the first ones first", async () => {
    const { source, rows, show } = open(10_000)
    await show(900, 910)
    await show(0, 10)
    const requested = source.offsets.length
    const find = (index: number) => rows.find((row) => row[0] === valueAt(index, 0))
    assert.equal(find(905), 905)
    assert.equal(find(7), 7)
    assert.equal(find(5000), null)
    assert.equal(
      rows.find(() => true),
      0,
    )
    assert.equal(source.offsets.length, requested)
  })

  test("a page larger than a window is read whole, without end", async () => {
    const { source, rows, show } = open(100_000, 1)
    await show(0, 40)
    assert.ok(rows.at(39) !== undefined)
    assert.equal(source.offsets.length, 80)
  })

  test("a failure is reported once, and is not tried again before `retry`", async () => {
    const { source, rows, errors, show } = open(1000)
    source.failNext(new Error("The server closed the connection."))
    await show(0, 10)
    assert.deepEqual(errors, ["Error: The server closed the connection."])
    assert.deepEqual(source.offsets, [0])
    rows.retry()
    await show(0, 10)
    assert.ok(rows.at(0) !== undefined)
    assert.equal(errors.length, 1)
  })
})

describe("the end of the rows", () => {
  test("is known once a window is not full", async () => {
    const { source, rows, show } = open(130)
    await show(0, 10)
    assert.equal(rows.count, null)
    await show(95, 105)
    assert.equal(rows.count, 130)
    assert.equal(source.counts, 0)
  })

  test("is known when the last window is full", async () => {
    const { source, rows, show } = open(200)
    await show(95, 105)
    assert.equal(rows.count, null)
    await show(190, 210)
    assert.equal(rows.count, 200)
    assert.equal(source.counts, 0)
  })

  test("is known when there are no rows", async () => {
    const { rows, show } = open(0)
    await show(0, 10)
    assert.equal(rows.count, 0)
  })

  test("is counted after a jump far past it, not searched window by window", async () => {
    const { source, rows, show } = open(1234)
    await show(900_000, 900_010)
    assert.equal(rows.count, 1234)
    assert.equal(source.counts, 1)
    assert.deepEqual(source.offsets, [900_000])
  })

  test("a count that fails is not tried again before `retry`", async () => {
    const { source, rows, errors, settle, show } = open(1234)
    rows.show(900_000, 900_010)
    await settle()
    source.failNext(new Error("The count failed."))
    await show(900_000, 900_010)
    assert.deepEqual([source.counts, errors.length, rows.count], [1, 1, null])
    rows.retry()
    await show(900_000, 900_010)
    assert.equal(rows.count, 1234)
  })

  test("follows rows that were added or removed after the count", async () => {
    const { source, rows, settle, show } = open(1000)
    rows.startCount()
    await settle()
    assert.equal(rows.count, 1000)
    source.rowCount = 850
    await show(980, 990)
    assert.equal(rows.count, 900)
    await show(890, 900)
    assert.equal(rows.count, 850)

    const grown = open(850)
    grown.rows.startCount()
    await grown.settle()
    grown.source.rowCount = 1000
    await grown.show(840, 850)
    assert.equal(grown.rows.count, null)
    await grown.show(890, 910)
    await grown.show(990, 1010)
    assert.equal(grown.rows.count, 1000)
  })

  test("a count can be stopped, and started again", async () => {
    const { source, rows, errors, settle } = open(1234)
    source.pause()
    rows.startCount()
    rows.startCount()
    assert.equal(rows.isCounting, true)
    assert.equal(source.counts, 1)
    rows.stopCount()
    assert.equal(rows.isCounting, false)
    rows.startCount()
    source.resume()
    await settle()
    assert.deepEqual([rows.count, rows.isCounting, source.counts], [1234, false, 2])
    assert.deepEqual(errors, [])
  })
})

test("closing cancels what is awaited, closes the source, and asks nothing more", async () => {
  const { source, rows, errors, settle } = open(1000)
  source.pause()
  rows.show(0, 10)
  rows.close()
  rows.close()
  rows.show(500, 510)
  rows.startCount()
  await settle()
  assert.deepEqual([source.cancelled, source.offsets, source.counts], [[0], [0], 0])
  assert.equal(source.closed, true)
  assert.deepEqual(errors, [])
})

test("rows are read wherever they are, once for each window, without being kept", async () => {
  const { source, rows, show } = open(1050)
  await show(0, 10)
  const asked = source.offsets.length
  const found = await rows.read([3, 520, 501, 1049, 1050, 4000])
  assert.deepEqual(
    [...found].map(([index, row]) => [index, row[0]]),
    [3, 520, 501, 1049].map((index) => [index, valueAt(index, 0)]),
  )
  assert.deepEqual(source.offsets.slice(asked), [500, 1000, 4000])
  assert.equal(rows.at(520), undefined)
  assert.deepEqual(
    rows.loaded().map(({ offset }) => offset),
    [0],
  )
})

/** A source that says about how many rows it has. */
class EstimatedSource extends SyntheticSource {
  readonly estimate: number

  constructor(rowCount: number, estimate: number) {
    super(rowCount, 1)
    this.estimate = estimate
  }

  override async estimateCount(): Promise<number | null> {
    return this.estimate
  }
}

describe("the estimate", () => {
  test("is there before the count, which replaces it", async () => {
    const { rows, show, settle } = open(1000, 100, undefined, new EstimatedSource(1000, 1200))
    await show(0, 10)
    assert.deepEqual([rows.estimate, rows.count], [1200, null])
    rows.startCount()
    await settle()
    assert.deepEqual([rows.estimate, rows.count], [null, 1000])
  })

  test("is not given once more rows than that were read", async () => {
    const { rows, show } = open(1000, 100, undefined, new EstimatedSource(1000, 150))
    await show(0, 10)
    assert.equal(rows.estimate, 150)
    await show(100, 110)
    assert.equal(rows.estimate, null)
  })
})

describe("the count that nobody asked for", () => {
  /** Rows counted in the background, and a clock to let time pass. */
  function openCounting(rowCount = 10_000) {
    const clock = new FakeClock()
    const state = { mayCount: true }
    const opened = open(rowCount, 100, {
      mayCount: () => state.mayCount,
      after: (delayMs, callback) => clock.after(delayMs, callback),
    })
    return { ...opened, clock, state }
  }

  test("starts once nothing was read for a moment", async () => {
    const { source, rows, show, settle, clock } = openCounting()
    await show(0, 10)
    clock.advance(countDelayMs - 1)
    assert.equal(source.counts, 0)
    clock.advance(1)
    assert.equal(source.counts, 1)
    // The cursor waits for nothing.
    assert.equal(rows.isCounting, false)
    await settle()
    assert.equal(rows.count, 10_000)
    rows.show(0, 10)
    clock.advance(countDelayMs)
    assert.equal(source.counts, 1)
  })

  test("is given up as soon as rows are needed, and starts again after them", async () => {
    const { source, rows, errors, show, settle, clock } = openCounting()
    await show(0, 10)
    source.pause()
    clock.advance(countDelayMs)
    assert.equal(source.counts, 1)
    // Moving among the rows in memory lets it go on.
    rows.stopCount()
    rows.show(5, 15)
    source.resume()
    source.pause()
    rows.show(5000, 5010)
    await Promise.resolve()
    clock.advance(countDelayMs)
    assert.equal(source.counts, 1)
    source.resume()
    await show(5000, 5010)
    assert.equal(rows.count, null)
    clock.advance(countDelayMs)
    await settle()
    assert.deepEqual([source.counts, rows.count], [2, 10_000])
    assert.deepEqual(errors, [])
  })

  test("does not run while the source is needed for something else", async () => {
    const { source, rows, show, settle, clock, state } = openCounting()
    state.mayCount = false
    await show(0, 10)
    clock.advance(countDelayMs)
    assert.equal(source.counts, 0)
    state.mayCount = true
    source.pause()
    rows.show(0, 10)
    clock.advance(countDelayMs)
    assert.equal(source.counts, 1)
    state.mayCount = false
    rows.show(0, 10)
    source.resume()
    await settle()
    assert.equal(rows.count, null)
  })

  test("gives way to the count that the user asks for", async () => {
    const { source, rows, show, settle, clock } = openCounting()
    await show(0, 10)
    source.pause()
    clock.advance(countDelayMs)
    rows.startCount()
    assert.deepEqual([source.counts, rows.isCounting], [2, true])
    source.resume()
    await settle()
    assert.deepEqual([rows.count, rows.isCounting], [10_000, false])
  })

  test("is not reported when it fails, nor tried again", async () => {
    const { source, rows, errors, show, settle, clock } = openCounting()
    await show(0, 10)
    source.failNext(new Error("canceling statement due to statement timeout"))
    clock.advance(countDelayMs)
    await settle()
    rows.show(0, 10)
    clock.advance(countDelayMs)
    assert.deepEqual([source.counts, rows.count, errors.length], [1, null, 0])
  })

  test("stops with the rows", async () => {
    const { source, rows, show, settle, clock } = openCounting()
    await show(0, 10)
    rows.close()
    clock.advance(countDelayMs)
    await settle()
    assert.deepEqual([source.counts, rows.isClosed], [0, true])
  })
  test("gives way to rows that are read for something else", async () => {
    const { source, rows, show, clock } = openCounting()
    await show(0, 10)
    source.pause()
    clock.advance(countDelayMs)
    const read = rows.read([5000])
    rows.show(0, 10)
    clock.advance(countDelayMs)
    // The one that was given up, and none while the row is read.
    assert.equal(source.counts, 1)
    source.resume()
    assert.equal((await read).size, 1)
    assert.equal(rows.count, null)
    rows.show(0, 10)
    clock.advance(countDelayMs)
    assert.equal(source.counts, 2)
  })
})

test("after a writing, everything is read again, and the count too", async () => {
  const { source, rows, show, errors, settle } = open(1050)
  await show(1040, 1050)
  assert.equal(rows.count, 1050)
  const { version } = rows
  source.rowCount = 1045
  source.removed = 5
  source.pause()
  rows.startCount()
  const update = () => null
  rows.refresh(update)
  assert.equal(source.update, update)
  assert.equal(rows.count, null)
  assert.equal(rows.at(1040), undefined)
  assert.notEqual(rows.version, version)
  source.resume()
  await settle()
  await show(1040, 1050)
  assert.deepEqual(rows.at(1040), [valueAt(1045, 0)])
  assert.equal(rows.count, 1045)
  assert.deepEqual(errors, [])
})

test("a writing gives up the count that nobody asked for, and lets it start again", async () => {
  const clock = new FakeClock()
  const source = new EstimatedSource(1000, 1200)
  const background: BackgroundCount = {
    mayCount: () => true,
    after: (delayMs, callback) => clock.after(delayMs, callback),
  }
  const { rows, show, settle, errors } = open(1000, 100, background, source)
  await show(0, 10)
  source.pause()
  clock.advance(countDelayMs)
  assert.equal(source.counts, 1)
  source.rowCount = 900
  rows.refresh((row) => row)
  source.resume()
  await settle()
  // The answer about the rows of before is not kept.
  assert.deepEqual([rows.count, rows.estimate], [null, null])
  await show(0, 10)
  assert.equal(rows.estimate, 1200)
  clock.advance(countDelayMs)
  await settle()
  assert.deepEqual([source.counts, rows.count], [2, 900])
  assert.deepEqual(errors, [])
})
