// Makes the sound of the video: node sound.ts writes out/sound.wav
// Every sound is computed here, from the times of the page and of the recording: there is no sample,
// so nothing has a licence of its own. All that has a pitch is in D major.
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { app, assembly, duration, endCard, sheets } from "./page/timeline.js"

const rate = 48_000

interface Recorded {
  marks: Record<string, number>
  /** Each time that something was typed, and how many characters. */
  strokes: [at: number, count: number][]
  /** The keys that the video shows. */
  keys: [at: number, key: string][]
}

/** The notes that are used, in hertz. */
const note = {
  ...{ D2: 73.42, A2: 110, D3: 146.83, A3: 220, B3: 246.94, D4: 293.66, E4: 329.63 },
  ...{ "F#4": 369.99, A4: 440, B4: 493.88, D5: 587.33, E5: 659.26, "F#5": 739.99, A5: 880 },
  ...{ B5: 987.77, D6: 1174.66, E6: 1318.51, "F#6": 1479.98, A6: 1760 },
} as const
/** Five notes that go well together in any order, from low to high. */
const scale = [
  ...[note.D4, note.E4, note["F#4"], note.A4, note.B4, note.D5, note.E5, note["F#5"]],
  ...[note.A5, note.B5, note.D6, note.E6, note["F#6"], note.A6],
]

const clamp = (value: number) => Math.max(0, Math.min(1, value))
const mix = (from: number, to: number, share: number) => from + (to - from) * share

/** The same numbers each time, so that the same video always has the same sound. */
let seed = 20_270_101
function random(): number {
  seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0
  return seed / 2 ** 32
}
const noise = () => random() * 2 - 1
/** A number close to 1: two sounds of the same kind are never quite the same. */
const about = (spread: number) => 1 + noise() * spread

const count = Math.ceil(duration * rate)
const channel = () => new Float32Array(count)
const direct = [channel(), channel()] as const
/** What goes through the room. */
const room = [channel(), channel()] as const

interface Place {
  /** From -1, left, to 1, right. */
  pan?: number
  /** How much of it goes to the room. */
  wet?: number
}

/** Adds a sound that starts at a time. `wave` gives its value, from the seconds since its start. */
function add(
  at: number,
  length: number,
  gain: number,
  wave: (seconds: number, share: number) => number,
  { pan = 0, wet = 0.2 }: Place = {},
): void {
  const from = Math.round(at * rate)
  const samples = Math.round(length * rate)
  const angle = ((pan + 1) * Math.PI) / 4
  const sides = [Math.cos(angle) * gain, Math.sin(angle) * gain] as const
  for (let index = 0; index < samples; index += 1) {
    const place = from + index
    const value = wave(index / rate, index / samples)
    if (place < 0 || place >= count) {
      continue
    }
    for (const side of [0, 1] as const) {
      const heard = value * sides[side]
      direct[side][place] = (direct[side][place] ?? 0) + heard
      room[side][place] = (room[side][place] ?? 0) + heard * wet
    }
  }
}

/** Keeps what is near a frequency. The frequency can change at each sample. */
function band(width: number): (input: number, frequency: number) => number {
  let [low, middle] = [0, 0]
  return (input, frequency) => {
    const g = Math.tan((Math.PI * Math.min(frequency, 18_000)) / rate)
    const a = 1 / (1 + g * (g + width))
    const high = (input - (width + g) * middle - low) * a
    const now = middle + g * high
    low += 2 * g * now
    middle = now + g * high
    return now * width
  }
}

/** The start of a sound, without a click. */
const attack = (seconds: number, length: number) => clamp(seconds / length)
const fall = (seconds: number, length: number) => Math.exp(-seconds / length)
const sine = (frequency: number, seconds: number) => Math.sin(2 * Math.PI * frequency * seconds)

/** A key of a keyboard: the finger, the plate, and the key that comes back. */
function key(at: number, gain = 1, deep = false): void {
  const [click, back] = [band(0.9), band(1.1)]
  const body = (deep ? 135 : 205) * about(0.07)
  const bright = (deep ? 2100 : 2900) * about(0.12)
  const release = (deep ? 0.085 : 0.062) * about(0.15)
  add(
    at,
    0.16,
    0.34 * gain * about(0.12),
    (t) => {
      const struck = click(noise() * fall(t, 0.0035), bright) * 2.6
      const plate = sine(body, t) * fall(t, deep ? 0.034 : 0.02) * attack(t, 0.0012) * 0.75
      const after = t - release
      const comes = after < 0 ? 0 : back(noise() * fall(after, 0.0025), bright * 1.35) * 0.8
      return struck + plate + comes
    },
    { pan: 0.22 + noise() * 0.12, wet: 0.1 },
  )
}

/** A bar of wood that is struck: a note without a hard edge. */
function wood(at: number, frequency: number, gain = 1, place: Place = {}): void {
  add(
    at,
    1.1,
    0.2 * gain,
    (t) =>
      attack(t, 0.002) *
      (sine(frequency, t) * fall(t, 0.22) +
        0.28 * sine(frequency * 3.93, t) * fall(t, 0.045) +
        0.1 * sine(frequency * 9.2, t) * fall(t, 0.012)),
    { pan: 0, wet: 0.5, ...place },
  )
}

/** Air that moves: from a frequency, up to another, and to a last one. */
function air(
  at: number,
  length: number,
  [from, top, to]: readonly [number, number, number],
  gain = 1,
  { pan = 0, to: panTo = pan, wet = 0.35 }: Place & { to?: number } = {},
): void {
  // Two times half of it, so that it can go from a side to the other.
  for (const [side, weight] of [
    [pan, (share: number) => Math.cos((share * Math.PI) / 2)],
    [panTo, (share: number) => Math.sin((share * Math.PI) / 2)],
  ] as const) {
    const filter = band(0.55)
    add(
      at,
      length,
      0.95 * gain,
      (_, share) => {
        const frequency =
          share < 0.5 ? from * (top / from) ** (share * 2) : top * (to / top) ** (share * 2 - 1)
        return filter(noise(), frequency) * Math.sin(Math.PI * share) ** 2 * weight(share)
      },
      { pan: side, wet },
    )
  }
}

/** Something heavy that comes to rest. */
function thump(at: number, frequency: number, gain = 1): void {
  let phase = 0
  add(
    at,
    0.5,
    0.5 * gain,
    (t) => {
      phase += (frequency * (1 + 1.3 * fall(t, 0.022))) / rate
      return Math.sin(2 * Math.PI * phase) * fall(t, 0.1) * attack(t, 0.003)
    },
    { wet: 0.18 },
  )
}

/** A panel that opens, or closes when `up` is false. */
function pop(at: number, up = true, gain = 1): void {
  let phase = 0
  add(
    at,
    0.16,
    0.22 * gain,
    (t, share) => {
      phase += (up ? mix(270, 620, share ** 0.5) : mix(520, 230, share ** 0.5)) / rate
      return Math.sin(2 * Math.PI * phase) * attack(t, 0.006) * fall(t, 0.04)
    },
    { wet: 0.4 },
  )
}

/** Notes that swell and stay together. */
function chord(at: number, notes: readonly number[], length: number, gain = 1, rise = 0.25): void {
  for (const [index, frequency] of notes.entries()) {
    const drift = about(0.0015)
    add(
      at,
      length,
      (0.13 * gain) / Math.sqrt(notes.length),
      (t, share) => {
        const swell = attack(t, rise) ** 1.5 * Math.min(1, (1 - share) * 2.2) ** 1.5
        const voice = sine(frequency, t) + 0.6 * sine(frequency * 1.003 * drift, t)
        return swell * (voice + 0.22 * sine(frequency * 2, t) + 0.07 * sine(frequency * 3, t))
      },
      { pan: notes.length < 2 ? 0 : mix(-0.5, 0.5, index / (notes.length - 1)), wet: 0.6 },
    )
  }
}

// ---------------------------------------------------------------- The drawing, and the assembly

/** A pen on paper: it is louder and higher when it goes faster. */
function pen(from: number, to: number, pan: number): void {
  const [paper, tip] = [band(0.8), band(0.35)]
  let grain = 0
  add(
    from - 0.01,
    to - from + 0.03,
    0.2,
    (_, share) => {
      const speed = Math.sin(Math.PI * share)
      grain += (random() - grain) * 0.02
      const rough = 0.45 + 1.3 * grain
      const input = noise()
      const heard = paper(input, mix(1500, 3300, speed)) + 0.5 * tip(input, mix(3800, 6200, speed))
      return heard * rough * speed ** 0.7
    },
    { pan, wet: 0.14 },
  )
  key(from - 0.012, 0.28)
}

function drawing(): void {
  for (const { file, from, to } of sheets) {
    pen(from, to, /sql|results/.test(file) ? 0.3 : -0.35)
  }
  const { together, landed, handedOver } = assembly
  air(together, landed - together, [180, 900, 260], 1.4, { pan: -0.5, to: 0.5 })
  for (const [index, { file }] of sheets.entries()) {
    // Each piece locks when it stops: see `spreadOf` in the page.
    const at = landed - 0.56 + index * 0.05
    const pan = /sql|results/.test(file) ? 0.3 : -0.35
    wood(at, scale[index] ?? note.D4, 0.75, { pan })
    key(at, 0.45, true)
  }
  thump(landed - 0.28, 62, 1.1)
  // The words come in from left to right.
  air(landed, handedOver - landed, [2200, 7000, 5200], 0.22, { pan: -0.7, to: 0.7 })
  for (let step = 0; step < 12; step += 1) {
    const pan = mix(-0.6, 0.6, step / 11)
    wood(landed + 0.05 + step * 0.05, 2 * (scale[2 + (step % 12)] ?? note.A5), 0.16, { pan })
  }
}

// ---------------------------------------------------------------- The program

type Clip = (typeof app)[number]

/** The rows that go by: a wheel with its teeth, and air that follows the speed. */
function scrolling(strokes: readonly { at: number; count: number }[]): void {
  const [first, last] = [strokes[0], strokes.at(-1)]
  if (first === undefined || last === undefined) {
    return
  }
  const fastest = Math.max(...strokes.map(({ count: rows }) => rows))
  const speedAt = (t: number) => {
    const index = Math.min(strokes.length - 1, Math.floor(t * 60))
    return (strokes[index]?.count ?? 0) / fastest
  }
  const length = last.at - first.at + 0.1
  const filter = band(0.7)
  let speed = 0
  add(
    first.at,
    length,
    0.34,
    (t) => {
      speed += (speedAt(t) - speed) * 0.0004
      return filter(noise(), 240 + 1500 * speed) * speed ** 1.2
    },
    { wet: 0.25 },
  )
  // A tooth for each picture would be a buzz: the teeth come closer, from 11 to 30 in a second.
  for (let t = 0; t < length - 0.1; t += 1 / mix(11, 30, speedAt(t))) {
    const tooth = band(0.5)
    const pitch = mix(1500, 3400, speedAt(t)) * about(0.03)
    add(
      first.at + t,
      0.03,
      mix(0.5, 0.36, speedAt(t)),
      (s) =>
        tooth(noise() * fall(s, 0.002), pitch) * 2 + 0.16 * sine(pitch / 4, s) * fall(s, 0.006),
      { pan: 0.15, wet: 0.08 },
    )
  }
}

/** The keys, and what they do, at the times they have in the video. */
function program(recorded: Recorded): void {
  const inVideo = ({ mark, in: skipped, from, to }: Clip) => {
    const start = (recorded.marks[mark] ?? Number.NaN) + skipped
    return <Value>(list: readonly [number, Value][]) =>
      list
        .map(([at, value]) => ({ at: from + at - start, value }))
        .filter(({ at }) => at >= from && at < to)
  }
  const pressed: { mark: string; at: number; key: string }[] = []
  let last = Number.NEGATIVE_INFINITY
  for (const clip of app) {
    const place = inVideo(clip)
    const strokes = place(recorded.strokes)
    pressed.push(
      ...place(recorded.keys).map(({ at, value }) => ({ mark: clip.mark, at, key: value })),
    )
    if (clip.mark === "scroll") {
      scrolling(strokes.map(({ at, value }) => ({ at, count: value })))
      continue
    }
    for (const { at } of strokes) {
      // Keys that are held repeat too fast to be heard one by one.
      if (at - last > 0.045) {
        const isEnter = pressed.some((one) => one.key === "Enter" && Math.abs(one.at - at) < 0.004)
        key(at, isEnter ? 1.15 : 0.85, isEnter)
        last = at
      }
    }
  }
  // The camera goes from a place to the next.
  for (const clip of app.slice(1)) {
    if ("look" in clip && clip.look !== undefined) {
      air(clip.from, 0.75, [160, 620, 200], 0.6, { pan: -0.25, to: 0.25 })
    }
  }
  const when = (mark: string, name: string): number => {
    const found = pressed.find((one) => one.mark === mark && one.key === name)
    if (found === undefined) {
      throw new Error(`The clip "${mark}" does not show the key ${name}, which has a sound.`)
    }
    return found.at
  }
  const queued = (at: number, frequency: number) => {
    wood(at + 0.05, frequency, 0.8)
    wood(at + 0.12, frequency * 1.5, 0.55)
  }

  pop(when("edit", "i") + 0.03, true, 0.8)
  queued(when("edit", "Enter"), note.D4)
  // The editor opens, and a word of the caption becomes another.
  pop(when("json", "E") + 0.03, true, 1.1)
  const word = app.find(({ insertsAt }) => insertsAt !== undefined)
  if (word?.insertsAt !== undefined) {
    for (const [index, frequency] of [note.A5, note.B5, note.D6, note["F#6"]].entries()) {
      wood(word.from + word.insertsAt + 0.12 + index * 0.055, frequency, 0.3, {
        pan: mix(-0.6, -0.2, index / 3),
      })
    }
  }
  const written = when("json", ":w") + 0.2
  pop(written, false, 0.9)
  queued(written, note.E4)
  pop(when("review", "a") + 0.03, true, 1.2)
  // Applied: the only sound that says that something is done.
  const applied = when("apply", "Enter") + 0.08
  for (const [index, frequency] of [note.D5, note["F#5"], note.A5, note.D6].entries()) {
    wood(applied + index * 0.075, frequency, 0.95)
  }
  thump(applied, 73, 0.7)
  chord(applied, [note.D4, note.A4, note["F#5"]], 1.3, 0.8, 0.05)

  air(when("structure", "]") + 0.02, 0.28, [900, 2600, 1500], 0.45, { pan: 0.4, to: -0.1 })
  // One note for each bar of the chart, as high as the bar.
  const bars = [note.D6, note.A5, note.D5, note["F#5"], note["F#5"]]
  for (const [index, frequency] of bars.entries()) {
    const pan = mix(-0.35, 0.55, index / (bars.length - 1))
    wood(when("chart", "]") + 0.06 + index * 0.07, frequency, 0.7, { pan })
  }

  pop(when("theme", "Enter") + 0.04, true, 1)
  // Each theme spreads with a chord of its own, and the last one comes home.
  const chords = [
    [note.D4, note["F#4"], note.A4],
    [note.B3, note.D4, note["F#4"]],
    [note.A3, note.E4, note.B4],
    [note.B3, note.E4, note.A4],
  ]
  const themes = pressed.filter((one) => one.mark === "theme" && one.key === "j")
  for (const [index, { at }] of themes.entries()) {
    air(at, 0.42, [260, 1500, 900], 0.4, { pan: 0.4, to: -0.4 })
    chord(at, chords[index % chords.length] ?? [], 0.6, 1, 0.04)
  }
  const home = when("theme", "gg")
  air(home, 0.75, [200, 1100, 160], 0.95, { pan: 0.5, to: -0.5 })
  thump(home + 0.03, 58, 0.8)
  chord(home, [note.D3, note.A3, note["F#4"], note.D5], 1.9, 1.25, 0.05)
}

// ---------------------------------------------------------------- The logo

/** The times are those of `drawLogo` in the page, from the end of the last clip. */
function logo(): void {
  const at = (seconds: number) => endCard + seconds
  air(at(0), 1.1, [900, 420, 110], 0.7)
  // The prompt, then its cursor that goes off and on.
  key(at(0.7), 0.8)
  key(at(0.82), 0.6)
  for (const [seconds, frequency] of [
    ...([[1.3, note.A5]] as const),
    ...([[4.55, note.D6]] as const),
  ]) {
    wood(at(seconds), frequency, 0.32)
  }
  // The head, the ears, and the way to the left.
  thump(at(1.4), 66, 1.1)
  air(at(1.35), 0.6, [200, 760, 420], 0.8)
  for (const [seconds, pan] of [
    [1.62, -0.5],
    [1.74, 0.5],
  ] as const) {
    air(at(seconds), 0.3, [320, 1150, 380], 0.75, { pan })
  }
  air(at(2), 0.95, [180, 800, 240], 0.85, { pan: 0.3, to: -0.4 })
  // One note for each letter of the name.
  for (let letter = 0; letter < 9; letter += 1) {
    const pan = mix(-0.2, 0.6, letter / 8)
    wood(at(2.68 + letter * 0.06), scale[3 + letter] ?? note.A5, 0.6, { pan })
  }
  air(at(3.2), 0.95, [1800, 5200, 3600], 0.15, { pan: -0.5, to: 0.5 })
  const end = duration - at(3.2)
  chord(at(3.2), [note.D3, note.A3, note.E4, note["F#4"], note.A4, note.D5], end, 1.5, 0.35)
  chord(at(3.2), [note.D2, note.A2], end, 0.65, 0.5)
  thump(at(3.24), 55, 0.9)
}

// ---------------------------------------------------------------- The room, and the file

/** A small room: echoes that are longer and longer, each a little darker than the one before. */
function echo(input: Float32Array, lengths: readonly number[]): Float32Array {
  const output = channel()
  for (const length of lengths) {
    const size = Math.round((length * rate) / 1000)
    const line = new Float32Array(size)
    // Each line is 60 dB lower after 1.5 s.
    const feedback = 10 ** ((-3 * length) / 1500)
    let dark = 0
    for (let index = 0; index < count; index += 1) {
      const heard = line[index % size] ?? 0
      dark += (heard - dark) * 0.45
      line[index % size] = (input[index] ?? 0) + dark * feedback
      output[index] = (output[index] ?? 0) + heard / lengths.length
    }
  }
  // Two short lines that repeat make the echoes too many to be told apart.
  for (const length of [5.1, 1.7]) {
    const size = Math.round((length * rate) / 1000)
    const line = new Float32Array(size)
    for (let index = 0; index < count; index += 1) {
      const kept = line[index % size] ?? 0
      const value = (output[index] ?? 0) + 0.6 * kept
      line[index % size] = value
      output[index] = kept - 0.6 * value
    }
  }
  return output
}

/** Writes the sound of the whole video, and returns its path. */
export function makeSound(): string {
  const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8")
  drawing()
  program(JSON.parse(read("out/app.json")) as Recorded)
  logo()
  const lengths = [
    [29.7, 37.1, 41.1, 43.7, 53.3, 61.7],
    [30.9, 35.3, 40.3, 45.1, 55.7, 59.9],
  ] as const
  const sides = ([0, 1] as const).map((side) => {
    const reverberated = echo(room[side], lengths[side])
    return direct[side].map((value, index) => value + 1.1 * (reverberated[index] ?? 0))
  })
  // The loudest moments are rounded instead of cut, and the last tenth of a second goes to nothing.
  const data = Buffer.alloc(count * 4)
  let peak = 0
  for (let index = 0; index < count; index += 1) {
    const end = clamp((count - index) / (0.1 * rate))
    for (const [side, samples] of sides.entries()) {
      const value = Math.tanh((samples[index] ?? 0) * 2.2) * 0.84 * end
      peak = Math.max(peak, Math.abs(value))
      data.writeInt16LE(Math.round(value * 32_767), index * 4 + side * 2)
    }
  }
  if (!(peak > 0)) {
    throw new Error("The sound is empty. Record the program again: node record/record.ts")
  }
  const header = Buffer.alloc(44)
  header.write("RIFF", 0)
  header.writeUInt32LE(36 + data.length, 4)
  header.write("WAVEfmt ", 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(2, 22)
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * 4, 28)
  header.writeUInt16LE(4, 32)
  header.writeUInt16LE(16, 34)
  header.write("data", 36)
  header.writeUInt32LE(data.length, 40)
  const path = fileURLToPath(new URL("out/sound.wav", import.meta.url))
  writeFileSync(path, Buffer.concat([header, data]))
  return path
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(makeSound())
}
