/** Writes how long the server took: `12 ms`, `12.3 s`. */
export function writeDuration(ms: number): string {
  return ms < 10_000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`
}
