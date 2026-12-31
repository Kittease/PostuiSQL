// Makes the sound of the video: node sound.ts [--music | --effects] writes out/sound.wav
// A calm music goes from the first picture to the last, so that no part is silent. The effects over
// it are few, soft, and of three kinds only: a key, air when the view changes, a low hit.
// Everything is computed here: there is no sample, so nothing has a licence of its own.
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { app, assembly, duration, endCard } from "./page/timeline.js"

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
  ...{ D2: 73.42, E2: 82.41, G2: 98, A2: 110, B2: 123.47, D3: 146.83, E3: 164.81 },
  ...{ "F#3": 185, G3: 196, A3: 220, B3: 246.94, "C#4": 277.18, D4: 293.66, E4: 329.63 },
  ...{ "F#4": 369.99, A4: 440, "F#5": 739.99, A5: 880 },
} as const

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

/** A key: a short, dull touch, with nothing that rings. */
function key(at: number, gain: number): void {
  const touch = band(1.2)
  const [body, dull] = [118 * about(0.05), 950 * about(0.1)]
  add(
    at,
    0.09,
    0.3 * gain * about(0.1),
    (t) =>
      touch(noise() * fall(t, 0.005), dull) * attack(t, 0.0015) * 1.8 +
      sine(body, t) * fall(t, 0.016) * attack(t, 0.003) * 0.7,
    { pan: 0.1 + noise() * 0.08, wet: 0.12 },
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

/** A low hit, felt more than heard. */
function hit(at: number, gain = 1): void {
  add(at, 1.4, 0.24 * gain, (t) => sine(55, t) * fall(t, 0.32) * attack(t, 0.014), { wet: 0.1 })
}

// ---------------------------------------------------------------- The music

/** The seconds of a beat. The parts of the video start on a beat, or less than 0.2 s from one. */
const beat = 0.5

/** The chords, from low to high, and when each one starts. Only the last one is at rest. */
const chords: readonly (readonly [at: number, notes: readonly number[]])[] = [
  [0, [note.D2, note.A2, note.D3, note.E3, note.A3]],
  [4, [note.D2, note.A2, note["F#3"], note.A3, note.E4]],
  [9, [note.B2, note.D3, note["F#3"], note.A3, note.D4]],
  [11.5, [note.G2, note.D3, note["F#3"], note.B3, note.D4]],
  [15.5, [note.A2, note.E3, note.A3, note.B3, note.E4]],
  [18, [note.B2, note.D3, note["F#3"], note.A3, note["C#4"]]],
  [21, [note.G2, note.D3, note.A3, note.B3, note["F#4"]]],
  [22.5, [note.D2, note.A2, note["F#3"], note.A3, note.E4]],
  [25.5, [note.G2, note.D3, note["F#3"], note.B3, note.D4]],
  [28.5, [note.E2, note.B2, note.G3, note.B3, note["F#4"]]],
  [31, [note.A2, note.E3, note.G3, note.B3, note.E4]],
  [33, [note.G2, note.D3, note["F#3"], note.A3, note.D4]],
  [36, [note.D2, note.A2, note["F#3"], note.A3, note.E4]],
]

/** A note that is held, as a choir of soft strings: three voices, a little apart. */
function hold(at: number, length: number, frequency: number, gain: number, pan: number): void {
  const bright = Math.min(1, 260 / frequency)
  for (const [voice, apart] of [-0.0022, 0.0004, 0.0025].entries()) {
    const [start, slow] = [random(), 0.09 + random() * 0.08]
    add(
      at,
      length,
      gain / 3,
      (t) => {
        const phase = frequency * (1 + apart) * t + start
        const wave =
          sine(1, phase) +
          0.42 * bright * sine(2, phase) +
          0.2 * bright * sine(3, phase) +
          0.08 * bright * sine(4, phase)
        const edge = smooth(clamp(t / 0.7)) * smooth(clamp((length - t) / 0.9))
        return wave * edge * (0.86 + 0.14 * sine(slow, t + start * 9))
      },
      { pan: clamp((pan + 1) / 2 + (voice - 1) * 0.16) * 2 - 1, wet: 0.45 },
    )
  }
}

const smooth = (share: number) => share * share * (3 - 2 * share)

/** One soft pulse: it has a slow start, so it moves the music without a sound of its own. */
function pulse(at: number, frequency: number, gain: number, pan: number): void {
  add(
    at,
    0.7,
    gain,
    (t) => attack(t, 0.022) * fall(t, 0.15) * (sine(frequency, t) + 0.18 * sine(frequency * 2, t)),
    { pan, wet: 0.5 },
  )
}

function music(): void {
  for (const [index, [from, notes]] of chords.entries()) {
    const to = chords[index + 1]?.[0] ?? duration
    // A chord is still there when the next one comes, and the last one goes with the picture.
    const [at, length] = [from - (index > 0 ? 0.3 : 0), to - from + (to < duration ? 0.9 : 0.3)]
    for (const [place, frequency] of notes.entries()) {
      hold(at, length, frequency, place === 0 ? 0.075 : 0.05, mix(-0.5, 0.5, place / 4))
    }
    // Eight pulses in a bar of two seconds, always as loud, on the notes in the middle.
    const order = [1, 3, 2, 4, 1, 3, 2, 3]
    for (let time = from; time < Math.min(to, 36) - 0.01; time += beat / 2) {
      const step = Math.round(time / (beat / 2))
      const frequency = notes[order[step % 8] ?? 1] ?? note.D3
      pulse(time, frequency, step % 2 === 0 ? 0.075 : 0.05, step % 2 === 0 ? -0.25 : 0.25)
    }
  }
}

// ---------------------------------------------------------------- The effects

type Clip = (typeof app)[number]

/** The view changes: always the same soft air. */
const change = (at: number, gain = 1) =>
  air(at - 0.1, 0.9, [170, 520, 190], 0.42 * gain, { pan: -0.2, to: 0.2 })

/** The drawing has the music alone. Then its pieces come together. */
function drawing(): void {
  const { together, landed } = assembly
  air(together, landed - together + 0.25, [150, 620, 200], 0.6, { pan: -0.35, to: 0.35 })
  hit(landed - 0.28, 0.9)
}

/** The rows that go by: only air, which follows their speed. */
function scrolling(strokes: readonly { at: number; count: number }[]): void {
  const [first, last] = [strokes[0], strokes.at(-1)]
  if (first === undefined || last === undefined) {
    return
  }
  const fastest = Math.max(...strokes.map(({ count: rows }) => rows))
  const filter = band(0.9)
  let speed = 0
  add(
    first.at,
    last.at - first.at + 0.3,
    0.2,
    (t) => {
      speed += ((strokes[Math.floor(t * 60)]?.count ?? 0) / fastest - speed) * 0.0002
      return filter(noise(), 220 + 620 * speed) * speed
    },
    { wet: 0.3 },
  )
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
  let last = Number.NEGATIVE_INFINITY
  for (const clip of app) {
    const place = inVideo(clip)
    const strokes = place(recorded.strokes)
    if (clip !== app[0]) {
      change(clip.from)
    }
    if (clip.mark === "scroll") {
      scrolling(strokes.map(({ at, value }) => ({ at, count: value })))
      continue
    }
    for (const { at } of strokes) {
      // The closer the keys are, the softer they get: a word is not louder than one key.
      const apart = at - last
      if (apart > 0.055) {
        key(at, mix(0.5, 1, clamp((apart - 0.055) / 0.3)))
        last = at
      }
    }
    const shown = place(recorded.keys)
    const when = (name: string): number => {
      const found = shown.find(({ value }) => value === name)
      if (found === undefined) {
        throw new Error(`The clip "${clip.mark}" does not show the key ${name}, which has a sound.`)
      }
      return found.at
    }
    if (clip.mark === "apply") {
      // Applied: the only moment of the story that has a light of its own.
      const at = when("Enter") + 0.05
      hit(at, 0.6)
      hold(at, 2.4, note["F#5"], 0.035, -0.3)
      hold(at, 2.4, note.A5, 0.025, 0.3)
    }
    if (clip.mark === "theme") {
      change(when("gg"), 1.2)
    }
  }
}

/** The times are those of `drawLogo` in the page, from the end of the last clip. */
function logo(): void {
  change(endCard + 0.1, 1.1)
  change(endCard + 1.45, 1.1)
  hit(endCard + 1.4, 0.8)
  hit(endCard + 3.1, 0.9)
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

/** Leaves the sound as it is up to 0.6, and rounds what is louder instead of cutting it. */
function limit(value: number): number {
  const over = Math.abs(value) - 0.6
  return over <= 0 ? value : Math.sign(value) * (0.6 + 0.25 * Math.tanh(over / 0.25))
}

/** Writes the sound of the whole video, and returns its path. */
export function makeSound(): string {
  const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8")
  if (!process.argv.includes("--effects")) {
    music()
  }
  if (!process.argv.includes("--music")) {
    drawing()
    program(JSON.parse(read("out/app.json")) as Recorded)
    logo()
  }
  const lengths = [
    [29.7, 37.1, 41.1, 43.7, 53.3, 61.7],
    [30.9, 35.3, 40.3, 45.1, 55.7, 59.9],
  ] as const
  const sides = ([0, 1] as const).map((side) => {
    const reverberated = echo(room[side], lengths[side])
    return direct[side].map((value, index) => value + 1.1 * (reverberated[index] ?? 0))
  })
  // The last tenth of a second goes to nothing.
  const data = Buffer.alloc(count * 4)
  let peak = 0
  for (let index = 0; index < count; index += 1) {
    const end = clamp((count - index) / (0.1 * rate))
    for (const [side, samples] of sides.entries()) {
      const value = limit((samples[index] ?? 0) * 2.7) * end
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
