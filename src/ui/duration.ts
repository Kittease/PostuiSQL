/** Writes how long the server took: `12 ms`, `12.3 s`. */
export function writeDuration(ms: number): string {
  return ms < 10_000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`
}

function twoDigits(value: number): string {
  return String(value).padStart(2, "0")
}

/** Writes the time of the day where the user is, such as `14:05:09`. */
export function writeTime(ms: number): string {
  const date = new Date(ms)
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map(twoDigits).join(":")
}
