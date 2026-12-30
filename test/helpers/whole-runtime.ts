// Lets a program link on Windows. Import it, for its effect only, in a program that a test compiles
// and that runs another program or listens to the process.
//
// scriptc 0.6.0 links only the parts of its runtime that a program uses, but the part for streams
// names functions of three others, and the part for the events of the process those of one other.
// The linkers of macOS and Linux forget a name that nothing reaches. That of Windows refuses it:
// "undefined symbol: scr_rl_open", "scr_stream_from_dyn_iter" or "scr_warning_new".

/** Uses what brings those parts in: an event of the process, a regular expression, `unknown`. */
async function useParts(value: unknown): Promise<boolean> {
  process.once("exit", () => {})
  return /./.test(String(await value))
}

// Never true, but scriptc leaves out a function that nothing calls.
if (process.argv.length > 100_000) {
  await useParts(process.argv)
}
